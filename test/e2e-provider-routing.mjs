// End to end: a subordinate pinned to a provider that was added by config alone runs on that endpoint,
// and the hub's default provider is never called. Network is stubbed, everything else is real.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-prov-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
process.env.HUB_KEYDIR = path.join(tmp, 'keys');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
fs.mkdirSync(process.env.HUB_KEYDIR, { recursive: true });
fs.writeFileSync(path.join(process.env.HUB_KEYDIR, 'acme-free'), 'sk-acme-123');
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const hits = [];
const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  hits.push(u);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'acme-small' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    hits.push('model:' + body.model + ' auth:' + String((opts.headers || {}).Authorization || ''));
    return reply({ content: 'invoices filed', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'finish', arguments: JSON.stringify({ summary: 'do invoice file kar diye.' }) } }] });
  }
  throw new Error('unexpected fetch ' + u);
};

const prov = await import('../providers.js');
prov.registerBuiltins(process.env.HUB_KEYDIR);
const added = prov.registerFromConfig({ id: 'acme-free', name: 'Acme Free', base: 'https://api.acme.test/v1', key_name: 'acme-free', models: ['acme-small'], ctx: 64000 });
assert.ok(!added.error, added.error);
assert.equal(added.has_key, true, 'the key file in the hub key directory was picked up');
console.log('  ok 1 an endpoint added by config alone has its key from the hub key directory');

const agent = await import('../agent.js');
const subs = await import('../subagents.js');

// a profile bound to that provider, saved through the same check the hub uses
const out = await agent.runAgent('file the invoices', { root: path.join(tmp, 'subwork'), maxSteps: 3, sid: 'sub-prov', model: 'acme-free:acme-small' });
assert.ok(out && out.summary, 'the pinned run finished');
const chatHits = hits.filter((h) => h.startsWith('model:'));
assert.ok(chatHits.length >= 1, 'the model call happened: ' + hits.join(', '));
assert.ok(chatHits.every((h) => h.includes('model:acme-small')), 'only the pinned model was asked: ' + chatHits.join(' | '));
assert.ok(chatHits.every((h) => h.includes('auth:Bearer sk-acme-123')), 'the config provider\'s own key was sent');
assert.ok(!hits.some((h) => h.includes('integrate.api.nvidia.com')), 'the default provider was not called: ' + hits.join(', '));
console.log('  ok 2 a run pinned to the config provider goes to that endpoint with that key, and nowhere else');

// a profile naming a keyless provider is refused when it is saved
const check = (provider, model) => {
  const p = prov.getProvider(provider);
  if (!p) return { error: 'no provider called "' + provider + '"' };
  let has = false; try { has = !!p.key(); } catch {}
  if (!has) return { error: 'provider "' + p.id + '" has no key in this hub, so nothing can run on it yet; add its key first, then save the profile' };
  if (model && p.fallbackModels.length && !p.fallbackModels.includes(model)) return { error: 'provider "' + p.id + '" does not list model "' + model + '" (it offers: ' + p.fallbackModels.join(', ') + ')' };
  return { provider: p };
};
const root = path.join(tmp, 'hub');
const refused = subs.saveProfile(root, { name: 'clerk', prompt: 'You file invoices and report what you filed.', provider: 'groq' }, { providerCheck: check });
assert.match(refused.error, /has no key in this hub/, 'groq has no key file here');
console.log('  ok 3 a profile on a provider with no key is refused at save time, with the reason');

const good = subs.saveProfile(root, { name: 'clerk', prompt: 'You file invoices and report what you filed.', provider: 'acme-free', model: 'acme-small' }, { providerCheck: check });
assert.ok(!good.error, good.error);
const spawned = await subs.spawnAgent({ goal: 'file the two invoices from the inbox', profile: 'clerk' }, { root, providerCheck: check });
assert.match(spawned, /running on acme-free:acme-small/);
console.log('  ok 4 a saved profile carries its provider and model, and the spawn says which API runs it');

console.log('\ne2e provider routing: all checks passed (' + hits.length + ' network calls seen)');
process.exit(0);
