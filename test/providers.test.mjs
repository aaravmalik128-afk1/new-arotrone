// Provider registry: one description per provider, wired into the existing router.
// Run: node test/providers.test.mjs
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// the job-path check imports the real agent, so it needs data and work dirs of its own
const _tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'providers-test-'));
process.env.HUB_DATA = path.join(_tmp, 'data'); fs.mkdirSync(process.env.HUB_DATA, { recursive: true });
process.env.HUB_WORK = path.join(_tmp, 'work'); fs.mkdirSync(process.env.HUB_WORK, { recursive: true });

globalThis.__HUBKEYS = { nvidia: 'k-nvidia', nvidia2: 'k-nvidia2', groq: 'k-groq', cohere: 'k-cohere', openrouter: 'k-openrouter', myprov: 'k-myprov', deadprov: 'k-dead', liveprov: 'k-live', novisprov: 'k-novis', statprov: 'k-stat' };

const calls = [];
const handlers = {};
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const reply = (text) => json({ choices: [{ message: { role: 'assistant', content: text } }] });
const host = (u) => { try { return new URL(u).host; } catch { return u; } };

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url); const h = host(u);
  if (u.endsWith('/models')) { const f = handlers[h]?.models; return f ? f() : json({ data: [{ id: 'm-default' }] }); }
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}'); calls.push({ host: h, body });
    const f = handlers[h]?.chat; return f ? f(body) : reply('hello from ' + h);
  }
  throw new Error('unexpected fetch ' + u);
};

const reg = await import('../providers.js');
const router = await import('../router.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);

// 1. the five existing endpoints are described, not assumed
const ids = reg.listProviders().map((p) => p.id);
for (const id of ['nvidia', 'nvidia2', 'groq', 'cohere', 'openrouter']) assert.ok(ids.includes(id), 'missing ' + id);
assert.strictEqual(reg.getProvider('nim').id, 'nvidia');
assert.strictEqual(reg.getProvider('NIM').id, 'nvidia', 'aliases are case-insensitive');
assert.strictEqual(reg.getProvider('nvidia').wire, 'chat_completions');
assert.strictEqual(reg.getProvider('openrouter').freeOnly, true);
assert.strictEqual(reg.getProvider('nvidia').caps.vision, true);
assert.strictEqual(reg.getProvider('groq').caps.vision, false);
ok('the existing providers are registered with wire format, aliases and capability flags');

// 2. a new OpenAI-compatible provider is one description
reg.registerProvider({ id: 'myprov', name: 'My Provider', base: 'https://api.myprov.test/v1', key: () => globalThis.__HUBKEYS.myprov, aliases: ['mp'], caps: { tools: true, vision: false }, prefer: [/^mp-/], fallbackModels: ['mp-small'] });
assert.ok(reg.availableProviders().some((p) => p.id === 'myprov'), 'a provider with a key is available');
assert.strictEqual(reg.getProvider('mp').id, 'myprov');
ok('a new OpenAI-compatible provider is added by describing it, and its alias resolves');

// 3. the registry refuses descriptions that cannot work
assert.throws(() => reg.registerProvider({ id: 'bad id', base: 'https://x/v1', key: () => 'k' }), /simple slug/);
assert.throws(() => reg.registerProvider({ id: 'okid', wire: 'carrier_pigeon', base: 'https://x/v1', key: () => 'k' }), /unknown wire format/);
assert.throws(() => reg.registerProvider({ id: 'okid', base: 'https://x/v1' }), /needs a key/);
assert.throws(() => reg.registerProvider({ id: 'otherprov', base: 'https://x/v1', key: () => 'k', aliases: ['mp'] }), /already used/);
assert.ok(!reg.getProvider('okid'), 'a refused description is not half-registered');
ok('a bad id, an unknown wire, a missing key and a taken alias are all refused');

// 4. provider:model references
const ref = reg.parseModelRef('groq:openai/gpt-oss-120b');
assert.strictEqual(ref.provider.id, 'groq');
assert.strictEqual(ref.model, 'openai/gpt-oss-120b');
assert.strictEqual(reg.parseModelRef('openai/gpt-oss-120b'), null, 'a bare model name is not a ref');
assert.strictEqual(reg.parseModelRef('nosuch:model'), null);
assert.strictEqual(reg.parseModelRef('groq:'), null);
ok('provider:model references resolve, and anything else is left to the caller');

// 5. a model ref routes the call to that provider only
calls.length = 0;
handlers['api.myprov.test'] = { models: () => json({ data: [{ id: 'mp-small' }, { id: 'mp-large' }] }) };
const r1 = await router.chat([{ role: 'user', content: 'hi' }], { model: 'mp:mp-large', timeoutMs: 8000 });
assert.strictEqual(r1.provider, 'myprov');
assert.strictEqual(r1.model, 'mp-large');
assert.strictEqual(calls.length, 1, 'one request, not a race across the whole chain');
assert.strictEqual(calls[0].body.model, 'mp-large');
assert.strictEqual(calls[0].body.temperature, 0.2);
ok('a provider:model ref sends the request to that provider with the model asked for');

// 6. capability flags drop a slot the call cannot use
reg.registerProvider({ id: 'novisprov', base: 'https://api.novis.test/v1', key: () => globalThis.__HUBKEYS.novisprov, caps: { tools: false, vision: false } });
reg.registerProvider({ id: 'liveprov', base: 'https://api.live.test/v1', key: () => globalThis.__HUBKEYS.liveprov, caps: { tools: true, vision: false } });
router.ROLE_SLOTS.captest = [['novisprov', 'nv-1'], ['liveprov', 'lv-1']];
calls.length = 0;
const r2 = await router.chat([{ role: 'user', content: 'hi' }], { role: 'captest', tools: [{ type: 'function', function: { name: 'x', description: 'x', parameters: { type: 'object', properties: {} } } }], timeoutMs: 8000 });
assert.strictEqual(r2.provider, 'liveprov', 'the provider that cannot do tool calls was skipped');
assert.ok(!calls.some((c) => c.host.includes('novis')), 'no request was sent to it');
assert.ok(calls[0].body.tools, 'tools were passed through');
calls.length = 0;
const r3 = await router.chat([{ role: 'user', content: 'hi' }], { role: 'captest', timeoutMs: 8000 });
assert.strictEqual(r3.provider, 'novisprov', 'without tools the first slot is used again');
ok('a provider without tool support is skipped when tools are passed, and used when they are not');

// 7. the per-provider request hook is applied (NIM rejects a name field on tool messages)
calls.length = 0;
handlers['integrate.api.nvidia.com'] = { chat: () => reply('ok') };
const msgs = [{ role: 'user', content: 'go' }, { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_dir', arguments: '{}' } }] }, { role: 'tool', tool_call_id: 'c1', name: 'list_dir', content: 'a.txt' }];
await router.chat(msgs, { model: 'nvidia:nemotron-x', timeoutMs: 8000 });
const sentTool = calls[0].body.messages.find((m) => m.role === 'tool');
assert.ok(sentTool, 'the tool message was sent');
assert.ok(!('name' in sentTool), 'the name field was stripped for this provider: ' + JSON.stringify(sentTool));
assert.strictEqual(msgs[2].name, 'list_dir', 'the caller\'s own array was not mutated');
ok('the provider request hook strips a field this provider rejects, without mutating the caller\'s messages');

// 8. a dead /models endpoint falls back to the curated model list
reg.registerProvider({ id: 'statprov', base: 'https://api.stat.test/v1', key: () => globalThis.__HUBKEYS.statprov, prefer: [/^st-/], fallbackModels: ['st-small', 'st-large'] });
handlers['api.stat.test'] = { models: () => json({ error: 'rate limited' }, 429) };
router.ROLE_SLOTS.stattest = [['statprov', null]];
calls.length = 0;
const r5 = await router.chat([{ role: 'user', content: 'hi' }], { role: 'stattest', timeoutMs: 8000 });
assert.strictEqual(r5.provider, 'statprov');
assert.strictEqual(r5.model, 'st-small', 'the curated list picked a model when /models failed');
ok('when the live model catalog fails, the provider still works from its curated list');

// 9. the fallback chain moves on when a provider fails
reg.registerProvider({ id: 'deadprov', base: 'https://api.dead.test/v1', key: () => globalThis.__HUBKEYS.deadprov });
handlers['api.dead.test'] = { chat: () => json({ error: 'boom' }, 500) };
router.ROLE_SLOTS.chaintest = [['deadprov', 'd-1'], ['liveprov', 'lv-1']];
calls.length = 0;
const r6 = await router.chat([{ role: 'user', content: 'hi' }], { role: 'chaintest', timeoutMs: 8000 });
assert.strictEqual(r6.provider, 'liveprov', 'the second provider answered');
assert.ok(calls.some((c) => c.host.includes('dead')), 'the first was tried');
ok('a failing provider falls through to the next one in the chain and the answer names the winner');

// 10. the registry describes what the hub can actually use
const st = reg.providerStatus();
const nv = st.find((p) => p.id === 'nvidia');
assert.deepStrictEqual(nv.caps, { tools: true, vision: true });
assert.strictEqual(nv.has_key, true);
assert.ok(st.some((p) => p.aliases.includes('nim')));
ok('providerStatus reports wire, capabilities, aliases and whether a key is present');

console.log('\nproviders: ' + n + ' checks passed');

// ---- the empty-slot bug: a capability filter must never leave a call with nothing to try ----
{
  const { planFor, explainSlots, registerProvider, registerBuiltins } = await import('../providers.js');
  registerBuiltins();
  // a provider that answers but does not declare tool support
  registerProvider({ id: 'plain', name: 'Plain', base: 'https://plain.example/v1', key: () => 'k', caps: { tools: false } });
  const slots = [['plain', 'some-model']];
  const tools = [{ type: 'function', function: { name: 'x', description: 'y', parameters: { type: 'object', properties: {} } } }];
  const plan = planFor(slots, { tools });
  assert.equal(plan.length, 1, 'a provider that cannot declare tools is still tried when nothing else has a key');
  assert.equal(plan[0][0].id, 'plain');
  // and a provider with no key is still dropped, with a reason
  const none = planFor([['ghost', 'm']], { tools });
  assert.equal(none.length, 0);
  assert.match(explainSlots([['ghost', 'm']], { tools }), /ghost: not registered/);
  assert.match(explainSlots([['plain', 'm']], { tools }), /plain: cannot take tools|plain: usable/);
  ok('a capability filter that empties the list falls back to a provider that has a key, and the reason is nameable');
}

// ---- the job path: role agent, full tool set, must pick a provider and finish ----
{
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, body: opts.body });
    if (u.endsWith('/chat/completions')) {
      const body = JSON.parse(opts.body || '{}');
      const last = body.messages[body.messages.length - 1];
      if (last.role === 'tool') return new Response(JSON.stringify({ choices: [{ message: { content: 'done' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response(JSON.stringify({ choices: [{ message: { content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_dir', arguments: '{"path":"."}' } }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const agent = await import('../agent.js');
  const res = await agent.runAgent('job path provider check', { root: process.env.HUB_WORK, maxSteps: 2 });
  globalThis.fetch = realFetch;
  assert.ok(calls.length >= 1, 'the job made at least one model call');
  const first = JSON.parse(calls.find((c) => String(c.url).endsWith('/chat/completions')).body);
  assert.ok((first.tools || []).length > 10, 'the full tool set was attached: ' + (first.tools || []).length);
  assert.ok(res.providers && res.providers.length, 'a provider was chosen for the job: ' + JSON.stringify(res.providers));
  assert.ok(!/no provider with a key/.test(String(res.summary || '')), 'the job did not die on the provider list: ' + res.summary);
  ok('a background job with the full tool set picks a provider and finishes');
}
