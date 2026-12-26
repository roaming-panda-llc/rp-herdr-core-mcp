import { z } from 'zod';
import { createHash } from 'node:crypto';

const terminal = z.string().regex(/^t[1-9][0-9bcdfghjkmnpqrstvwxyz]*$/).max(32);
const integer = z.number().int().nonnegative().safe();
export const controlInput = z.object({
  host: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/), terminal,
  action_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  inspected_and_authorized: z.literal(true)
}).strict();
// Shared by HTTP requests: claiming an action before any await prevents concurrent
// replay. Consumed after dispatch even on uncertainty. This is not durable storage.
const attempts = new WeakMap();
export const menuKey = z.enum(['up', 'down', 'left', 'right', 'tab', 'space', 'enter']);
export const menuInput = controlInput.extend({ key: menuKey }).strict();
export const menuPolicy = z.object({
  enabled: z.boolean().default(false),
  approvals: z.array(z.object({
    action_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    terminal, created_ms: integer, pid: integer.positive(),
    action: z.literal('interact-nonapproval-menu'), key: menuKey,
    selection_text: z.string().min(1).max(512).optional(),
    status: z.string().min(1).max(128).nullable(),
    screen_rows: z.object({ start: integer, end: integer }).strict()
      .refine(({ start, end }) => start < end, 'Screen row range must be nonempty').optional(),
    screen_sha256: z.string().regex(/^[a-f0-9]{64}$/), expires_ms: integer
  }).strict().refine(a => !['enter', 'space'].includes(a.key) || !!a.selection_text, 'Confirmation requires an inspected textual selection marker')).max(100).default([])
}).strict().refine(p => new Set(p.approvals.map(a => a.action_id)).size === p.approvals.length, 'Duplicate menu action IDs');
export async function pressMenuKey(ctx, input, signal) {
  const args = menuInput.parse(input);
  const policy = ctx.config.menu && menuPolicy.parse(ctx.config.menu);
  if (args.host !== ctx.id) throw new Error('Menu host mismatch');
  if (!policy?.enabled || !ctx.config.coreId) throw new Error('Menu control is not configured for this core');
  const approval = policy.approvals.find(a => a.action_id === args.action_id && a.terminal === args.terminal && a.key === args.key);
  if (!approval) throw new Error('No matching menu action');
  const check = () => {
    if (signal?.aborted) throw new Error('Request cancelled before menu key dispatch');
    if (Date.now() >= approval.expires_ms) throw new Error('Menu action approval expired');
  };
  check();
  let used = attempts.get(ctx.core);
  if (!used) attempts.set(ctx.core, used = new Set());
  if (used.has(args.action_id)) throw new Error('Menu action already attempted or pending; delivery is not retried automatically');
  used.add(args.action_id);
  let dispatched = false;
  try {
    const verify = async () => {
      const snapshot = await ctx.core.call('terminal.list', { all: false }, ctx.config.coreId);
      const matches = snapshot?.terminals?.filter(t => t.address === args.terminal);
      const t = matches?.length === 1 ? matches[0] : null;
      if (!t || t.created_ms !== approval.created_ms || t.state !== 'live' || !Number.isSafeInteger(t.pid) || t.pid <= 0 || t.pid !== approval.pid || t.reason) throw new Error('Menu terminal lifetime or process differs from the configured snapshot');
      if ((t.status?.state ?? null) !== approval.status) throw new Error('Menu terminal state differs from the configured snapshot; no key was sent');
      check();
    };
    await verify();
    const screen = await ctx.core.call('terminal.read', { terminal: args.terminal, lines: 0 }, ctx.config.coreId);
    if (screen?.complete !== true || typeof screen.text !== 'string') throw new Error('Menu screen is incomplete');
    let inspected = screen.text;
    if (approval.screen_rows) {
      const { start, end } = approval.screen_rows;
      const rows = screen.text.split('\n');
      if (end > rows.length) throw new Error('Configured menu rows are outside the current screen');
      inspected = rows.slice(start, end).join('\n');
    }
    if (createHash('sha256').update(inspected).digest('hex') !== approval.screen_sha256) throw new Error('Menu screen differs from the configured snapshot');
    if (['enter', 'space'].includes(args.key) && (!approval.selection_text ||
      !inspected.includes(approval.selection_text) || screen.text.split(approval.selection_text).length !== 2)) {
      throw new Error('Menu selection marker must occur exactly once in the screen and within the inspected rows');
    }
    await verify();
    check();
    dispatched = true;
    const result = await ctx.core.call('terminal.keys', { terminal: args.terminal, keys: [args.key] }, ctx.config.coreId, { signal, deadlineMs: approval.expires_ms });
    if (!Number.isSafeInteger(result?.turn) || result.turn < 0 || !(result.status === null || typeof result.status === 'string')) throw new Error('Invalid menu key response; delivery is UNKNOWN; no automatic retry');
    return { key: args.key, outcome: 'unverified', host: ctx.id, terminal: args.terminal, action_id: args.action_id, delivery: 'core_acknowledged', readback_required: true, preflight_status: approval.status, atomic_status_guard: null, atomic_lifetime_guard: false, turn: result.turn, status: result.status };
  } finally {
    if (!dispatched) used.delete(args.action_id);
  }
}
