import assert from 'node:assert/strict';
import { test } from 'node:test';
import { controlLifecycle } from '../src/lifecycle.js';

test('lifecycle delegates termination and finished-record removal to Core', async () => {
  const calls = [];
  const ctx = { id: 'test', config: { coreId: 'core-a', lifecycle: { enabled: false } },
    core: { async call(method, params, id) {
      calls.push({ method, params, id });
      return method === 'terminal.kill' ? { state: 'finished' } : { removed: 't1' };
    } }
  };
  assert.deepEqual((await controlLifecycle(ctx, { terminal: 't1', action: 'terminate' })).result, { state: 'finished' });
  assert.deepEqual((await controlLifecycle(ctx, { terminal: 't1', action: 'remove_finished' })).result, { removed: 't1' });
  assert.deepEqual(calls, [
    { method: 'terminal.kill', params: { terminal: 't1' }, id: 'core-a' },
    { method: 'terminal.rm', params: { terminal: 't1' }, id: 'core-a' }
  ]);
});
