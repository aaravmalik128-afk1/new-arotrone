// End-to-end inside Arow: a provider added at runtime answers a real chat turn through the real loop.
// Run: node test/e2e-provider.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-prov-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
process.env.HUB_SKILL_NUDGE = '0';
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
// No built-in provider has a key here: the only way this turn can answer is the runtime provider.
globalThis.__HUBKEYS = {};

let calls = 0;
const bodies = [];
const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (!u.startsWith('https://api.newprov.test/v1/')) throw new Error('unexpected provider ' + u);
  if (u.endsWith('/models')) return replyModels();
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}'); bodies.push(body); calls++;
    if (calls === 1) return reply({ content: '', tool_calls: [{ id: 'p1', type: 'function', function: { name: 'list_dir', arguments: JSON.stringify({ path: '.' }) } }] });
    return reply({ content: 'Naye provider se jawab: folder dekh liya.' });
  }
  throw new Error('unexpected fetch ' + u);
};
const replyModels = () => new Response(JSON.stringify({ data: [{ id: 'np-flagship-1' }] }), { status: 200, headers: { 'content-type': 'application/json' } });

const reg = await import('../providers.js');
const router = await import('../router.js');

// one description, one key, one place in the chain
globalThis.__HUBKEYS.newprov = 'k-newprov';
reg.registerProvider({ id: 'newprov', name: 'New Provider', base: 'https://api.newprov.test/v1', key: () => globalThis.__HUBKEYS.newprov, aliases: ['np'], caps: { tools: true, vision: false }, prefer: [/^np-flagship/] });
router.ROLE_SLOTS.chat.unshift(['newprov', null]);
console.log('ok - a provider was added by describing it and putting it first in the chain');

const agent = await import('../agent.js');
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;
const res = await agent.converse(session, 'naya provider test: folder dekho');
assert.match(String(res.reply), /Naye provider se jawab/, 'the reply came back through the new provider: ' + res.reply);
assert.ok((res.providers || []).some((x) => String(x).startsWith('newprov')), 'the loop reports which provider answered: ' + JSON.stringify(res.providers));
console.log('ok - the real chat turn answered through the runtime provider, providers ' + JSON.stringify(res.providers));

const body = bodies[0];
assert.strictEqual(body.model, 'np-flagship-1', 'the model came from the new provider\'s own /models list: ' + body.model);
assert.ok(Array.isArray(body.tools) && body.tools.length > 20, 'the real tool list was sent to it (' + (body.tools || []).length + ')');
assert.ok(body.tools.some((t) => t.function.name === 'tool_search'), 'including tool_search, since tools are deferred');
assert.ok(body.messages.length > 1, 'the system prompt and the message were sent');
console.log('ok - it received the real tool list (' + body.tools.length + ') and answered a tool call through the real dispatch');

const st = reg.providerStatus().find((p) => p.id === 'newprov');
assert.strictEqual(st.has_key, true);
assert.strictEqual(st.wire, 'chat_completions');
console.log('ok - the registry reports it as available with its wire format');

console.log('\ne2e provider: all checks passed (' + calls + ' model calls)');
