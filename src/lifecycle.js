import { z } from 'zod';
import { controlInput } from './controls.js';

export const lifecycleInput = z.object({
  ...controlInput,
  action: z.enum(['terminate', 'remove_finished'])
});

export async function controlLifecycle(ctx, input, signal) {
  const { terminal, action } = lifecycleInput.parse(input);
  const method = action === 'terminate' ? 'terminal.kill' : 'terminal.rm';
  const result = await ctx.core.call(method, { terminal }, ctx.config.coreId, { signal });
  return { host: ctx.id, terminal, action, result };
}
