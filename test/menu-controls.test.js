import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { makeServer } from '../src/server.js';
import { EventManager } from '../src/events.js';

test('keyboard input forwards one key or a sequence without configured menu state', async t => {
  const calls = [];
  const core = { async call(method, params, id) {
    calls.push({ method, params, id });
    return { turn: 1, status: null };
  } };
  const server = makeServer(core, { coreId: 'core-a', menu: { enabled: false } });
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });

  for (const input of [{ key: 'esc' }, { keys: ['ctrl+c', 'up', 'enter'] }]) {
    const response = await client.callTool({ name: 'keys', arguments: { terminal: 't1', ...input } });
    assert.equal(response.isError, undefined);
  }
  assert.deepEqual(calls, [
    { method: 'terminal.keys', params: { terminal: 't1', keys: ['esc'] }, id: 'core-a' },
    { method: 'terminal.keys', params: { terminal: 't1', keys: ['ctrl+c', 'up', 'enter'] }, id: 'core-a' }
  ]);
  const ambiguous = await client.callTool({ name: 'keys', arguments: { terminal: 't1', key: 'esc', keys: ['enter'] } });
  assert.equal(ambiguous.isError, true);
  assert.equal(calls.length, 2);
});

test('legacy menu settings do not change event store identity', () => {
  const config = { hosts: { local: { coreId: 'core-a', connection: { type: 'unix', socketPath: '/tmp/core' } } } };
  const state = new EventManager(null, config, { autoDispatch: false }).state;
  const store = { load: () => structuredClone(state) };
  config.hosts.local.menu = { enabled: true, approvals: [] };
  config.hosts.local.lifecycle = { enabled: false };
  assert.deepEqual(new EventManager(null, config, { store, autoDispatch: false }).state, state);
  config.hosts.local.coreId = 'different';
  assert.throws(() => new EventManager(null, config, { store, autoDispatch: false }), /different core/);
});
