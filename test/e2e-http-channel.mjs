// End-to-end: a message arrives over HTTP, runs through the real agent loop, and the reply comes back.
// Run: node test/e2e-http-channel.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-http-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
let prompts = [];
const realFetch = globalThis.fetch; // the http channel talks to localhost through this
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.includes('nvidia') && !u.endsWith('/chat/completions') && !u.endsWith('/models')) return realFetch(url, opts);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    const last = body.messages[body.messages.length - 1];
    prompts.push(String(last.content || ''));
    return reply({ content: 'HTTP se aaya jawab: ' + String(last.content || '').slice(0, 40) });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const ch = await import('../channel.js');
const { startHttpAdapter } = await import('../adapters/http.js');

const deps = {
  sessionFor: (inb) => agent.sessionFor('ch-' + inb.user.id, { role: inb.user.role || 'admin', root: process.env.HUB_WORK }),
  converse: (session, text, o) => agent.converse(session, text, o),
  takeClarify: (s) => { const c = s.clarify; delete s.clarify; return c || null; },
  clarifyKeyboard: (c) => ({ inline_keyboard: c.options.map((o, i) => [{ text: o, callback_data: 'cl:' + i }]) }),
};
const h = await startHttpAdapter({ port: 0, token: 'secret-token', deps, log: () => {} });
const url = h.url;

// a bad token is refused before anything runs
let r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'hi', chat_id: 1 }) });
assert.strictEqual(r.status, 401);
// and a body without a message is refused with the reason
r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-token': 'secret-token' }, body: JSON.stringify({ chat_id: 1 }) });
assert.strictEqual(r.status, 400);
assert.match((await r.json()).error, /empty message/);
console.log('ok - the http channel refuses a bad token and a message with no text');

// a real message goes through the whole loop
r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-token': 'secret-token' }, body: JSON.stringify({ text: 'channel test karo', chat_id: 77, user_id: 501, name: 'Tester' }) });
assert.strictEqual(r.status, 200);
const body = await r.json();
assert.match(String(body.reply), /HTTP se aaya jawab/, JSON.stringify(body));
assert.ok(prompts.some((p) => /channel test karo/.test(p)), 'the message reached the model');
console.log('ok - an HTTP message ran through the real agent loop and the reply came back in the response: ' + body.reply);

// a different person over the same channel gets their own session and their own work dir
const r2 = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-token': 'secret-token' }, body: JSON.stringify({ text: 'doosra user', chat_id: 78, user_id: 502, role: 'user' }) });
assert.strictEqual(r2.status, 200);
const s2 = agent.sessionFor('ch-502', { role: 'user', root: process.env.HUB_WORK });
assert.notStrictEqual(s2, globalThis.__HUBSESSION, 'a normal user never shares the admin session');
assert.strictEqual(s2.role, 'user');
assert.match(s2.root, /users[\/\\]ch-502/);
console.log('ok - a normal user on the channel gets their own session and work dir');

// the health check answers without touching the agent
const hr = await fetch(url + '/health');
assert.strictEqual(hr.status, 200);
assert.strictEqual((await hr.json()).channel, 'http');
console.log('ok - the channel health check answers');

h.server.close();
const st = ch.channelStatus().find((c) => c.id === 'http');
assert.ok(st, 'the http channel is in the registry');
assert.strictEqual(st.caps.buttons, false);
console.log('ok - the http channel is registered with its real capabilities (text only)');

console.log('\ne2e http channel: all checks passed');
