// End-to-end: the model reaches Discord through the real dispatch chain, and the answer is the real
// one for this hub - no token, so it says so. Then, with a token, the call reaches the REST API with
// the bot's own header and the reply is trimmed.
// Run: node test/e2e-discord.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-discord-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
delete process.env.DISCORD_BOT_TOKEN;
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, args) => ({ content: '', tool_calls: [{ id: 'q' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const script = [
  call('discord', { action: 'list_guilds' }),
  { content: 'Discord par koi bot nahi laga hai.' },
];
const toolResults = [];
const discordCalls = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') toolResults.push(String(last.content));
    return reply(script.shift() || { content: 'bas.' });
  }
  if (u.startsWith('https://discord.com/api/v10')) {
    discordCalls.push({ url: u, auth: (opts.headers || {}).Authorization });
    return new Response(JSON.stringify([{ id: '1', name: 'Test server', owner: true, permissions: '9', junk: 'x' }]), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;
await agent.converse(session, 'discord par kaun kaun se server hain');

assert.match(String(toolResults[0]), /^unavailable: no Discord bot token/, 'the gate answered: ' + toolResults[0]);
assert.equal(discordCalls.length, 0, 'nothing was sent to Discord without a token');
console.log('ok - inside the loop, discord answered that there is no token, and made no request');

// Now with a token: the same dispatch path really calls the API.
process.env.DISCORD_BOT_TOKEN = 'e2e-token';
const s2 = agent.sessionFor('admin2', { role: 'admin', root: process.env.HUB_WORK });
await s2.ready;
script.push(call('discord', { action: 'list_guilds' }), { content: 'ek server hai.' });
await agent.converse(s2, 'ab discord dekho');
assert.equal(discordCalls.length, 1, 'exactly one request reached Discord');
assert.equal(discordCalls[0].auth, 'Bot e2e-token');
const rows = JSON.parse(String(toolResults.at(-1)));
assert.deepEqual(Object.keys(rows[0]).sort(), ['id', 'name', 'owner', 'permissions']);
console.log('ok - with a token the real chain called /users/@me/guilds with the bot header and trimmed the answer');

console.log('\ne2e discord: all checks passed');
