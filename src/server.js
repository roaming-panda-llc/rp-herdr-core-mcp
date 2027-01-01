import { lifecycleInput, controlLifecycle } from './lifecycle.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { idSchema } from './config.js';
import { HostRuntime, resolveHost } from './runtime.js';
import { createSession } from './create.js';
import { menuInput, pressMenuKey, terminalName } from './controls.js';
import { createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { McpError, ErrorCode, RequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createEventManager, eventsCatalog } from './events.js';

const textResult = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
const clip = (value, length = 512) => typeof value === 'string' ? value.slice(0, length) : null;

// Reuse the SDK's metadata validation, including progress tokens and extensions.
const requestMeta = RequestSchema.shape.params.unwrap().shape._meta;
const callbackCategories = new Set(['challenge_failed', 'timeout', 'http_4xx', 'http_5xx']);
function logSubscribeOutcome(outcome, category) {
  // Only internal constants reach this sink. Never log request data or exceptions.
  // Diagnostics must not change the result if the stderr sink is unavailable.
  try { console.error(JSON.stringify({ method: 'events/subscribe', outcome, category })); } catch {}
}


export function makeServer(core, config, sharedEventManager, principal = 'stdio') {
  const bridgeMayStartCore = core instanceof HostRuntime && [...core.hosts.values()].some(h => h.config.connection.type === 'ssh');
  const server = new McpServer({ name: 'rp-herdr-core-mcp', version: '0.2.0' });

  // Register events capability and handlers if enabled (opt-in, default disabled)
  let eventManager;
  if (config.events?.enabled === true) {
    eventManager = sharedEventManager ?? createEventManager(core, config);
    if (!sharedEventManager) eventManager.restrictOwner(principal);
    server.server.registerCapabilities({ events: {} });

    // Start polling after server initialization
    const originalConnect = server.connect.bind(server);
    server.connect = async (transport) => {
      await originalConnect(transport);
      await eventManager.startPolling();
    };

    // Stop polling on server close
    const originalClose = server.close.bind(server);
    server.close = async () => {
      if (!sharedEventManager) await eventManager.stopPolling();
      await originalClose();
    };
    
    // Also handle transport close
    const onTransportClose = server.server.onclose;
    server.server.onclose = () => {
      onTransportClose?.();
      if (!sharedEventManager) void eventManager.stopPolling();
    };

    // Define event request schemas with method literals
    const EventsListRequestSchema = RequestSchema.extend({
      method: z.literal('events/list'),
      params: z.object({ _meta: requestMeta, cursor: z.string().optional() }).optional()
    });
    const subscribeParams = z.object({ _meta: requestMeta, name: z.string(), arguments: z.record(z.string(), z.unknown()).optional(), delivery: z.object({ mode: z.literal('webhook'), url: z.string().url().max(2048), secret: z.string().max(128) }).strict(), cursor: z.string().max(128).nullable().optional(), ttlMs: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional() }).strict();
    const EventsSubscribeRequestSchema = RequestSchema.extend({
      method: z.literal('events/subscribe'),
      // Observe validation without replacing SDK parsing/error behavior. Keeping
      // the method literal intact also preserves SDK capability checks.
      params: z.preprocess(value => {
        if (!subscribeParams.safeParse(value).success) logSubscribeOutcome('rejected', 'schema_invalid');
        return value;
      }, subscribeParams)
    });
    const EventsUnsubscribeRequestSchema = RequestSchema.extend({
      method: z.literal('events/unsubscribe'),
      params: z.object({ _meta: requestMeta, name: z.string(), arguments: z.record(z.string(), z.unknown()).optional(), delivery: z.object({ mode: z.literal('webhook'), url: z.string().url().max(2048) }).strict() }).strict()
    });

    // events/list - returns the event catalog
    server.server.setRequestHandler(
      EventsListRequestSchema,
      async ({ params }, extra) => {
        return eventManager.handleList(params);
      }
    );

    // events/subscribe - creates or refreshes a subscription
    server.server.setRequestHandler(
      EventsSubscribeRequestSchema,
      async ({ params }, extra) => {
        const owner = principal;
        try {
          const result = await eventManager.handleSubscribe(owner, params);
          logSubscribeOutcome('accepted', 'success');
          return result;
        } catch (error) {
          const callback = error.code === -32015;
          const reason = callback && callbackCategories.has(error.data?.reason) ? error.data.reason : 'callback_failed';
          logSubscribeOutcome('rejected', callback ? reason : 'handler_failed');
          throw new McpError(error.code === -32015 ? -32015 : ErrorCode.InvalidParams, error.message, error.data);
        }
      }
    );
    
    // events/unsubscribe - stops a subscription
    server.server.setRequestHandler(
      EventsUnsubscribeRequestSchema,
      async ({ params }, extra) => {
        const owner = principal;
        try {
          return await eventManager.handleUnsubscribe(owner, params);
        } catch (error) {
          throw new McpError(error.code === -32015 ? -32015 : ErrorCode.InvalidParams, error.message, error.data);
        }
      }
    );
  }

  const wrap = fn => async (args, extra) => {
    try { return textResult(await fn(args, extra)); }
    catch (error) { return { isError: true, content: [{ type: 'text', text: error.message.slice(0, 1000) }] }; }
  };
  server.registerTool('list_sessions', {
    description: 'List Herdr terminal records. Pagination reflects separate snapshots.',
    inputSchema: { host: idSchema.optional(), include_finished: z.boolean().default(false), offset: z.number().int().min(0).max(100000).default(0), limit: z.number().int().min(1).max(100).default(25) },
    annotations: { readOnlyHint: !bridgeMayStartCore, destructiveHint: false, openWorldHint: false }
  }, wrap(async ({ host, include_finished, offset, limit }) => {
    const ctx = resolveHost(core, config, host);
    const result = await ctx.core.call('terminal.list', { all: include_finished }, ctx.config.coreId);
    if (!Array.isArray(result?.terminals)) throw new Error('Invalid terminal.list result');
    const records = result.terminals;
    return { host: ctx.id, total: records.length, excluded_federated: 0, next_offset: offset + limit < records.length ? offset + limit : null,
      sessions: records.slice(offset, offset + limit).map(t => ({ address: t.address, created_ms: t.created_ms, name: clip(t.name), title: clip(t.title), state: clip(t.state), status: t.status ? { state: clip(t.status.state) } : null, foreground: t.foreground ? { name: clip(t.foreground.name) } : null, send_enabled: t.state === 'live' })) };
  }));
  server.registerTool('read_output', {
    description: 'Read a terminal screen or the requested number of history lines.',
    inputSchema: { host: idSchema.optional(), terminal: terminalName, lines: z.number().int().nonnegative().default(0), max_chars: z.number().int().min(1).max(32768).default(12000) },
    annotations: { readOnlyHint: !bridgeMayStartCore, destructiveHint: false, openWorldHint: false }
  }, wrap(async ({ host, terminal, lines, max_chars }) => {
    const ctx = resolveHost(core, config, host);
    const r = await ctx.core.call('terminal.read', { terminal, lines }, ctx.config.coreId);
    if (typeof r?.text !== 'string') throw new Error('Invalid terminal.read result');
    return { host: ctx.id, terminal, text: r.text.slice(-max_chars), truncated: r.text.length > max_chars, complete: r.complete === true && r.text.length <= max_chars, how: clip(r.how), why: clip(r.why) };
  }));
  server.registerTool('send_prompt', {
    description: 'Send text through Herdr Core with its terminal submission behavior. Optionally specify a Core status predicate or force input.',
    inputSchema: { host: idSchema.optional(), terminal: terminalName, prompt: z.string().min(1), force: z.boolean().default(false), if_status: z.string().optional() },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, wrap(async ({ host, terminal, prompt, force, if_status }, extra) => {
    const ctx = resolveHost(core, config, host);
    const params = { terminal, text: prompt, force, wait: false, ...(if_status === undefined ? {} : { if: if_status }) };
    const result = await ctx.core.call('terminal.send', params, ctx.config.coreId, { signal: extra?.signal });
    return { ...result, host: ctx.id, terminal, atomic_status_guard: if_status ?? null, task_completed: false };
  }));
  server.registerTool('list_hosts', {
    description: 'List configured hosts and profile identifiers, with a connectivity and version check for each core.',
    inputSchema: {}, annotations: { readOnlyHint: !bridgeMayStartCore, destructiveHint: false, openWorldHint: false }
  }, wrap(async () => {
    const hosts = core instanceof HostRuntime ? [...core.hosts.values()] : [resolveHost(core, config)];
    return { hosts: await Promise.all(hosts.map(async h => {
      const info = { host: h.id, profiles: Object.entries(h.config.profiles ?? {}).map(([id, p]) => ({ id, agent: p.agent, projects: Object.keys(p.projects), variants: Object.keys(p.variants) })) };
      try { const hello = await h.core.call('hello', { generation: 1, framed: false }, h.config.coreId); return { ...info, available: true, version: hello.version }; }
      catch (error) { return { ...info, available: false, error: error.message.slice(0, 300) }; }
    })) };
  }));
  server.registerTool('create_session', {
    description: 'Launch a terminal with argv and a working directory, or select a configured profile. The request ID identifies the creation attempt for reconciliation.',
    inputSchema: z.object({
      host: idSchema.optional(),
      argv: z.array(z.string()).min(1).optional(),
      cwd: z.string().min(1).optional(),
      workspace: z.string().min(1).optional(),
      profile: idSchema.optional(),
      project: idSchema.optional(),
      variant: idSchema.optional(),
      name: z.string().min(1).optional(),
      request_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/)
    }).refine(({ argv, cwd, profile, project, variant }) => argv
      ? !!cwd && !profile && !project && !variant
      : !!profile && !!project && !cwd, 'Provide argv and cwd, or a profile and project'),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, wrap((args, extra) => createSession(resolveHost(core, config, args.host), args, extra?.signal, eventManager)));
  server.registerTool('keys', {
    description: 'Send a named key or a sequence of keys through Herdr Core.',
    inputSchema: menuInput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, wrap((args, extra) => pressMenuKey(resolveHost(core, config, args.host), args, extra?.signal)));
  server.registerTool('control_terminal_lifecycle', {
    description: 'Terminate a terminal program or remove a finished terminal record through Herdr Core.',
    inputSchema: lifecycleInput,
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, wrap((args, extra) => controlLifecycle(resolveHost(core, config, args.host), args, extra?.signal)));
  server.registerTool('native_exec', {
    description: 'Execute argv through Herdr Core and return its command result. Stdout and stderr are base64.',
    inputSchema: { host: idSchema.optional(), argv: z.array(z.string()).min(1), cwd: z.string().optional(), timeout: z.number().positive().default(60) },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, wrap(({ host, argv, cwd, timeout }, extra) => {
    const ctx = resolveHost(core, config, host);
    return ctx.core.call('machine.exec', { argv, ...(cwd === undefined ? {} : { cwd }), timeout }, ctx.config.coreId,
      { signal: extra?.signal, timeoutMs: (timeout + 2) * 1000, maxBytes: 16 * 1024 * 1024, native: true });
  }));
  server.registerTool('core_call', {
    description: 'Call a method advertised by the selected Herdr Core with native JSON-RPC parameters.',
    inputSchema: { host: idSchema.optional(), method: z.string().min(1), params: z.record(z.string(), z.unknown()).default({}) },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  }, wrap(({ host, method, params }, extra) => {
    const ctx = resolveHost(core, config, host);
    return ctx.core.call(method, params, ctx.config.coreId, { signal: extra?.signal, native: true });
  }));
  return server;
}

export function makeHttpApp(core, config, token) {
  if (typeof token !== 'string' || Buffer.byteLength(token) < 32 || /replace|example|changeme/i.test(token)) throw new Error('HTTP requires a real HERDR_MCP_TOKEN of at least 32 bytes');
  const origin = new URL(config.publicOrigin);
  if (origin.protocol !== 'https:' || origin.pathname !== '/' || origin.username || origin.password || origin.search || origin.hash) throw new Error('publicOrigin must be a bare HTTPS origin');
  const digest = s => createHash('sha256').update(s).digest();
  const expected = digest(`Bearer ${token}`);
  const app = express();
  const events = config.events?.enabled ? createEventManager(core, config) : undefined;
  const principal = `bearer:${createHash('sha256').update(`Bearer ${token}`).digest('hex')}`;
  if (events) events.restrictOwner(principal);
  app.locals.startEvents = async () => events?.startPolling();
  app.locals.closeEvents = async () => events?.stopPolling();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (![origin.host, '127.0.0.1', `127.0.0.1:${config.port}`].includes(req.headers.host)) return res.status(403).end();
    if (req.headers.origin && req.headers.origin !== origin.origin) return res.status(403).end();
    // This bearer-only adapter does not publish OAuth protected-resource metadata.
    // A discovery probe must see absence, not an empty authentication challenge.
    // Keep this exception exact and read-only; it never reaches MCP or core.
    if (['GET', 'HEAD'].includes(req.method) &&
        ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource'].includes(req.path)) return res.status(404).end();
    if (!timingSafeEqual(digest(req.headers.authorization ?? ''), expected)) return res.status(401).set('WWW-Authenticate', 'Bearer').end();
    next();
  });
  app.use(express.json({ limit: '64kb', strict: true }));
  app.post('/mcp', async (req, res) => {
    const server = makeServer(core, config, events, principal);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.once('close', () => { void transport.close(); void server.close(); });
    try { await server.connect(transport); await transport.handleRequest(req, res, req.body); }
    catch { if (!res.headersSent) res.status(500).json({ error: 'MCP request failed' }); }
  });
  app.all('/mcp', (_req, res) => res.status(405).set('Allow', 'POST').end());
  app.use((_req, res) => res.status(404).end());
  app.use((error, _req, res, _next) => res.status(error.type === 'entity.too.large' ? 413 : 400).json({ error: 'Invalid request body' }));
  return app;
}
