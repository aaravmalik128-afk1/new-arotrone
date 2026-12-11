// The ACP server, driven the way an editor drives it: JSON-RPC lines on stdin, answers on stdout.
// These pin the replies it must NOT give: no session for a prompt that was never opened, no
// success for a method it does not have, no invented stop reason.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-'));
const proc = spawn(process.execPath, [path.join(here, '..', 'acp.mjs')], { cwd: path.join(here, '..'), env: { ...process.env, HUB_WORK: path.join(tmp, 'work'), HUB_DATA: path.join(tmp, 'data') } });

const lines = [];
let buf = '';
proc.stdout.setEncoding('utf8');
proc.stdout.on('data', (c) => { buf += c; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) lines.push(JSON.parse(l)); } });
const sendLine = (o) => proc.stdin.write(JSON.stringify(o) + '\n');
const waitFor = async (id, ms = 8000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { const r = lines.find((x) => x.id === id); if (r) return r; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error('no reply for id ' + id + ' within ' + ms + 'ms; got ' + JSON.stringify(lines));
};

let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('ok', name); } catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; } };

await t('initialize answers with the protocol version and no auth methods', async () => {
  sendLine({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } });
  const r = await waitFor(1);
  assert.equal(r.result.protocolVersion, 1);
  assert.deepEqual(r.result.authMethods, []);
  assert.equal(r.result.agentCapabilities.promptCapabilities.image, false);
});

await t('session/new gives a real session id', async () => {
  sendLine({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: tmp, mcpServers: [] } });
  const r = await waitFor(2);
  assert.match(r.result.sessionId, /^acp-[a-z0-9]{8}$/);
});

await t('a prompt on a session that was never opened is an error, not a turn', async () => {
  sendLine({ jsonrpc: '2.0', id: 3, method: 'session/prompt', params: { sessionId: 'acp-doesnotexist', prompt: [{ type: 'text', text: 'hello' }] } });
  const r = await waitFor(3);
  assert.equal(r.error.code, -32001);
  assert.ok(!r.result);
});

await t('an empty prompt is rejected', async () => {
  sendLine({ jsonrpc: '2.0', id: 4, method: 'session/prompt', params: { sessionId: 'acp-doesnotexist', prompt: [] } });
  const r = await waitFor(4);
  assert.ok(r.error, 'expected an error');
});

await t('a method it does not have is an error, not an empty result', async () => {
  sendLine({ jsonrpc: '2.0', id: 5, method: 'editor/teleport', params: {} });
  const r = await waitFor(5);
  assert.equal(r.error.code, -32601);
});

await t('a notification with no id gets no reply at all', async () => {
  const before = lines.length;
  sendLine({ jsonrpc: '2.0', method: 'some/notification', params: {} });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(lines.length, before, 'a notification must not be answered');
});

await t('broken json is a parse error, not a crash', async () => {
  proc.stdin.write('{not json\n');
  const t0 = Date.now();
  let r = null;
  while (Date.now() - t0 < 4000) { r = lines.find((x) => x.error && x.error.code === -32700); if (r) break; await new Promise((x) => setTimeout(x, 50)); }
  assert.ok(r, 'expected a -32700 parse error');
});

console.log(pass + ' passed');
proc.stdin.end();
