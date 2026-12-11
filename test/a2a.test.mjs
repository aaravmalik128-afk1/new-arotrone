// Guards around the agent-to-agent surface. The point of these is the replies it must NOT give:
// no card to a caller without the token, no turn without the token, no peer reply without the peer
// token, and no secret inside the public card.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a2a-'));
process.env.HUB_DATA = dir;
const A = await import('../a2a.js');

let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok', name); } catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; } };

t('the public card has no secret in it', () => {
  const card = JSON.stringify(A.agentCard('http://hub.example:1234'));
  assert.ok(!/token/i.test(card), 'card must not mention a token');
  assert.ok(!card.includes(A.token('a2a')), 'card must not carry the a2a token');
  assert.ok(!card.includes(A.token('peer')), 'card must not carry the peer token');
});

t('a card points the caller at the real endpoint', () => {
  const c = A.agentCard('http://hub.example:1234/');
  assert.equal(c.url, 'http://hub.example:1234/api/a2a');
  assert.ok(Array.isArray(c.skills) && c.skills.length >= 4);
});

t('a2a token is stable across calls and is 48 hex', () => {
  const a = A.token('a2a'); const b = A.token('a2a');
  assert.equal(a, b);
  assert.match(a, /^[0-9a-f]{48}$/);
});

t('the peer token is a different secret from the a2a token', () => {
  assert.notEqual(A.token('a2a'), A.token('peer'));
});

t('a request with no token is refused', () => {
  assert.equal(A.authOk({ headers: {} }, 'a2a'), false);
});

t('a request with the wrong token is refused', () => {
  assert.equal(A.authOk({ headers: { authorization: 'Bearer nope' } }, 'a2a'), false);
});

t('the a2a token does not open the peer route', () => {
  assert.equal(A.authOk({ headers: { authorization: 'Bearer ' + A.token('a2a') } }, 'peer'), false);
});

t('the right token is accepted', () => {
  assert.equal(A.authOk({ headers: { authorization: 'Bearer ' + A.token('a2a') } }, 'a2a'), true);
});

t('an unknown rpc method is an error, not an empty success', async () => {
  const r = await A.handleA2A({ jsonrpc: '2.0', id: 7, method: 'message/nope' });
  assert.equal(r.id, 7);
  assert.equal(r.error.code, -32601);
  assert.ok(!r.result);
});

t('a message with no text part is rejected before any turn runs', async () => {
  const r = await A.handleA2A({ jsonrpc: '2.0', id: 8, method: 'message/send', params: { message: { role: 'user', parts: [] } } });
  assert.equal(r.error.code, -32602);
});

t('tasks/get for an unknown id is an error, not a made-up task', async () => {
  const r = await A.handleA2A({ jsonrpc: '2.0', id: 9, method: 'tasks/get', params: { id: 'task-nope' } });
  assert.equal(r.error.code, -32001);
});

t('a peer dm with no text is refused, not sent', async () => {
  const r = await A.receivePeer({ from: 'x', text: '  ' });
  assert.equal(r.error, 'no text');
});

t('a peer url that is not http(s) is refused', async () => {
  await assert.rejects(() => A.sendPeer({ url: 'file:///etc/passwd', text: 'hi' }), /http/);
});

console.log(pass + ' passed');
