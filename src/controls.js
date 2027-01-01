import { z } from 'zod';
import { idSchema } from './config.js';

export const terminalName = z.string().min(1);
export const controlInput = {
  host: idSchema.optional(),
  terminal: terminalName,
  // Accept callers using the previous action fields.
  action_id: z.string().optional(),
  inspected_and_authorized: z.boolean().optional()
};
const namedKey = z.string().min(1);
export const menuInput = z.object({
  ...controlInput,
  key: namedKey.optional(),
  keys: z.array(namedKey).min(1).optional()
}).refine(input => (input.key !== undefined) !== (input.keys !== undefined), 'Provide key or keys');

export async function pressMenuKey(ctx, input, signal) {
  const { terminal, key, keys = [key] } = menuInput.parse(input);
  const result = await ctx.core.call('terminal.keys', { terminal, keys }, ctx.config.coreId, { signal });
  return { ...result, host: ctx.id, terminal, keys, delivery: 'core_acknowledged' };
}
