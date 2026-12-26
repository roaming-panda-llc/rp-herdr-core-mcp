import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import net from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { configSchema } from '../src/config.js';
import { CoreClient } from '../src/core.js';
import { makeServer } from '../src/server.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

async function wire(t, failure, override = {}) {
  const calls = [], sockets = new Set();
  const hello = { version: '0.1.18', generation: 1, framed: false, core: { id: 'test-core' }, methods: ['terminal.keys'], ...override };
  const accept = s => {
    sockets.add(s); s.on('error', () => {}); s.on('close', () => sockets.delete(s)); let buffer = '';
    s.on('data', chunk => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const m = JSON.parse(buffer.slice(0, i)); buffer = buffer.slice(i + 1); calls.push(m);
        if (m.method === 'hello') {
          const reply = () => s.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: hello }) + '\n');
          if (failure === 'slow-hello') setTimeout(reply, 40); else reply();
        }
        else if (failure === 'disconnect') s.destroy();
        else if (failure === 'shape') s.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: {} }) + '\n');
        else if (failure === 'flush') s.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, data: { kind: 'unavailable' } } }) + '\n');
        else if (failure === 'rejected') s.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, data: { kind: 'status_mismatch' } } }) + '\n');
        else if (failure === 'malformed') s.write('broken\n');
        else if (failure === 'success') s.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { status: 'idle', turn: 1 } }) + '\n');
      }
    });
  };
  let server, dir, connect, socketPath;
  if (process.env.HC_MCP_INTEGRATION === '1') {
    dir = await mkdtemp(join(tmpdir(), 'menu-test-')); socketPath = join(dir, 'core.sock');
    server = net.createServer(accept); server.listen(socketPath); await once(server, 'listening');
  } else connect = () => {
    const a = new EventEmitter(), b = new EventEmitter(); let closed = false;
    a.write = data => queueMicrotask(() => { if (!closed) b.emit('data', Buffer.from(data)); });
    b.write = data => queueMicrotask(() => { if (!closed) a.emit('data', Buffer.from(data)); });
    a.destroy = b.destroy = () => { if (closed) return; closed = true; queueMicrotask(() => { a.emit('close'); b.emit('close'); }); };
    accept(b); queueMicrotask(() => a.emit('connect')); return a;
  };
  const core = new CoreClient({ socketPath, connect, timeoutMs: 100 });
  t.after(async () => { core.close(); for (const s of sockets) s.destroy(); if (server) await new Promise(r => server.close(r)); if (dir) await rm(dir, { recursive: true, force: true }); });
  return { core, calls };
}
for (const failure of ['timeout', 'disconnect', 'malformed', 'shape', 'rejected', 'flush']) test(`menu key ${failure} after dispatch is unknown and never retried`, async t => {
  const f = await wire(t, failure);
  await assert.rejects(f.core.call('terminal.keys', { terminal: 't1', keys: ['enter'] }, 'test-core'), e => e.delivery === 'unknown' && /no automatic retry/.test(e.message));
  assert.equal(f.calls.filter(c => c.method === 'terminal.keys').length, 1);
});
for (const version of ['0.1.18', '0.1.23', '0.2.0']) {
  test(`menu keys use the advertised capability on Core ${version}`, async t => {
    const f = await wire(t, 'success', { version });
    const result = await f.core.call('terminal.keys', { terminal: 't1', keys: ['enter'] }, 'test-core');
    assert.deepEqual(result, { status: 'idle', turn: 1 });
    assert.equal(f.calls.filter(c => c.method === 'terminal.keys').length, 1);
  });
}
for (const override of [{ version: 'invalid' }, { methods: [] }, { core: { id: 'wrong' } }]) {
  test(`invalid key handshake sends nothing: ${JSON.stringify(override)}`, async t => {
    const f = await wire(t, 'success', override);
    await assert.rejects(f.core.call('terminal.keys', { terminal: 't1', keys: ['enter'] }, 'test-core'));
    assert.ok(!f.calls.some(c => c.method === 'terminal.keys'));
  });
}
test('cancellation during core handshake prevents key dispatch', async t => {
  const f = await wire(t, 'success'), controller = new AbortController(); controller.abort();
  await assert.rejects(f.core.call('terminal.keys', { terminal: 't1', keys: ['enter'] }, 'test-core', { signal: controller.signal }), /cancelled/);
  assert.ok(!f.calls.some(c => c.method === 'terminal.keys'));
});
test('send_prompt still rejects Escape and other raw controls before touching core', async t => {
  const server = makeServer({ call() { assert.fail('Raw controls must never reach core'); } }, { sendAllowlist: [] });
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair(); await server.connect(a); await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  for (const prompt of ['\x1b', '\x03', '\r']) assert.equal((await client.callTool({ name: 'send_prompt', arguments: { terminal: 't1', prompt } })).isError, true);
});

test('approval expiring during core handshake prevents key dispatch', async t => {
  const f = await wire(t, 'slow-hello');
  await assert.rejects(f.core.call('terminal.keys', { terminal: 't1', keys: ['enter'] }, 'test-core', { deadlineMs: Date.now() + 15 }), /expired before dispatch/);
  assert.ok(!f.calls.some(c => c.method === 'terminal.keys'));
});
test('retired Escape settings still load without registering a tool', async t => {
  const config = configSchema.parse({ socketPath: '/tmp/test', escape: { enabled: true, approvals: [] } });
  const server = makeServer({ call() { assert.fail('Tool discovery must not access the core'); } }, config);
  const client = new Client({ name: 'test', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  await client.connect(b);
  t.after(async () => { await client.close(); await server.close(); });
  const tools = (await client.listTools()).tools.map(tool => tool.name);
  assert.ok(tools.includes('keys'));
  assert.ok(!tools.includes('press_escape'));
  assert.ok(!tools.includes('press_menu_key'));
});
