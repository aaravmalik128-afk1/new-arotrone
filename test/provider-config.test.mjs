// A new free API is a config entry, not a code change; and a subordinate's API is settled when its
// profile is saved, refused with the reason if that provider has no key.
import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { registerBuiltins, registerFromConfig, loadProviderConfigs, allowRequest, ceilingOf, getProvider, setKeyReader, listProviders } from '../providers.js';
import { saveProfile, loadProfile, spawnAgent, setSpawnRunner, subTool, setIdMaker } from '../subagents.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'hub-prov-'));

test('an OpenAI-compatible endpoint is added by config alone', () => {
  const r = registerFromConfig({ id: 'acme-free', name: 'Acme Free', base: 'https://api.acme.test/v1', key_env: 'ACME_KEY', models: ['acme-small', 'acme-large'] }, { env: { ACME_KEY: 'sk-test-123' } });
  assert.ok(!r.error, r.error);
  assert.equal(r.provider.id, 'acme-free');
  assert.deepEqual(r.models, ['acme-small', 'acme-large']);
  assert.equal(r.has_key, true);
  const p = getProvider('acme-free');
  assert.equal(p.base, 'https://api.acme.test/v1');
  assert.equal(p.key(), 'sk-test-123');
  assert.deepEqual(p.fallbackModels, ['acme-small', 'acme-large']);
});

test('config without a key still registers, but reports has_key false', () => {
  const r = registerFromConfig({ id: 'nokey-api', base: 'https://api.nokey.test/v1', models: ['m1'] }, { env: {} });
  assert.ok(!r.error, r.error);
  assert.equal(r.has_key, false);
});

test('bad configs are refused with the reason, not registered', () => {
  assert.match(registerFromConfig({ base: 'https://x.test/v1', models: ['m'] }).error, /needs an id/);
  assert.match(registerFromConfig({ id: 'nobase', models: ['m'] }).error, /base url/);
  assert.match(registerFromConfig({ id: 'ftp', base: 'ftp://x', models: ['m'] }).error, /http/);
  assert.match(registerFromConfig({ id: 'nomodel', base: 'https://x.test/v1', models: [] }).error, /model/);
  assert.equal(getProvider('nobase'), null);
});

test('a directory of config files loads, and a broken file is reported not fatal', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ id: 'dir-a', base: 'https://a.test/v1', models: ['am'], key_env: 'A_KEY' }));
  fs.writeFileSync(path.join(dir, 'b.json'), JSON.stringify([{ id: 'dir-b', base: 'https://b.test/v1', models: ['bm'] }, { id: 'dir-c', base: 'https://c.test/v1', models: ['cm'] }]));
  fs.writeFileSync(path.join(dir, 'bad.json'), '{ not json');
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'ignored');
  const out = loadProviderConfigs(dir);
  assert.deepEqual(out.loaded.sort(), ['dir-a', 'dir-b', 'dir-c']);
  assert.equal(out.failed.length, 1);
  assert.match(out.failed[0], /bad\.json/);
  assert.ok(getProvider('dir-c'));
});

test('the key reader falls back to the hub key directory', () => {
  setKeyReader((name) => (name === 'hubkey-api' ? 'sk-from-keydir' : ''));
  const r = registerFromConfig({ id: 'hubkey-api', base: 'https://k.test/v1', models: ['km'] });
  assert.equal(r.has_key, true);
  assert.equal(getProvider('hubkey-api').key(), 'sk-from-keydir');
  setKeyReader(null);
});

test('a request ceiling is enforced per provider and does not touch others', () => {
  const r = registerFromConfig({ id: 'capped', base: 'https://cap.test/v1', models: ['cm'], ceiling_per_min: 2 }, { env: {} });
  assert.equal(r.ceiling, 2);
  assert.equal(ceilingOf('capped'), 2);
  assert.equal(allowRequest('capped'), true);
  assert.equal(allowRequest('capped'), true);
  assert.equal(allowRequest('capped'), false);
  assert.equal(allowRequest('uncapped-provider'), true, 'a provider with no ceiling is never blocked');
  // the window is a minute: a timestamp older than that frees a slot
  assert.equal(allowRequest('capped', Date.now() + 61000), true);
});

test('profile_save refuses a provider with no key, and says why', () => {
  const root = tmp();
  const check = (provider, model) => {
    const p = getProvider(provider);
    if (!p) return { error: 'no provider called "' + provider + '"' };
    if (!p.key()) return { error: 'provider "' + p.id + '" has no key in this hub' };
    if (model && p.fallbackModels.length && !p.fallbackModels.includes(model)) return { error: 'provider does not list model ' + model };
    return { provider: p };
  };
  const noKey = saveProfile(root, { name: 'clerk', prompt: 'You file invoices and report what you filed.', provider: 'nokey-api' }, { providerCheck: check });
  assert.match(noKey.error, /no key/);
  const unknown = saveProfile(root, { name: 'clerk', prompt: 'You file invoices and report what you filed.', provider: 'ghost' }, { providerCheck: check });
  assert.match(unknown.error, /no provider called/);
  const badModel = saveProfile(root, { name: 'clerk', prompt: 'You file invoices and report what you filed.', provider: 'acme-free', model: 'nope-9b' }, { providerCheck: check });
  assert.match(badModel.error, /does not list model/);
  const ok = saveProfile(root, { name: 'clerk', prompt: 'You file invoices and report what you filed.', provider: 'acme-free', model: 'acme-small' }, { providerCheck: check });
  assert.ok(!ok.error, ok.error);
  const back = loadProfile(root, 'clerk');
  assert.equal(back.provider, 'acme-free');
  assert.equal(back.model, 'acme-small');
});

test('a model without a provider is refused: the API has to be named', () => {
  const root = tmp();
  const r = saveProfile(root, { name: 'clerk', prompt: 'You file invoices and report what you filed.', model: 'acme-small' });
  assert.match(r.error, /give a provider/);
});

test('the spawn runner is handed the pinned provider:model, and a keyless provider refuses at spawn', async () => {
  const root = tmp();
  let seen = null;
  setSpawnRunner(async (rec) => { seen = rec; return { summary: 'filed 2 invoices' }; });
  setIdMaker(() => 'sub-test-1');
  const check = (provider) => { const p = getProvider(provider); if (!p) return { error: 'no provider called "' + provider + '"' }; if (!p.key()) return { error: 'provider "' + p.id + '" has no key in this hub' }; return { provider: p }; };
  saveProfile(root, { name: 'clerk', prompt: 'You file invoices and report what you filed.', provider: 'acme-free', model: 'acme-small' }, { providerCheck: check });

  const out = await spawnAgent({ goal: 'file the two invoices in the inbox', profile: 'clerk' }, { root, providerCheck: check });
  assert.match(out, /spawned sub-test-1/);
  assert.match(out, /running on acme-free:acme-small/);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(seen.provider, 'acme-free');
  assert.equal(seen.model, 'acme-small');

  const refused = await spawnAgent({ goal: 'file the two invoices in the inbox', profile: 'clerk', provider: 'nokey-api' }, { root, providerCheck: check });
  assert.match(refused, /error: provider "nokey-api" has no key/);

  const viaTool = await subTool('agent_spawn', { goal: 'x'.repeat(20), profile: 'clerk', provider: 'nokey-api' }, { root, providerCheck: check });
  assert.match(viaTool, /has no key/, 'the tool path refuses the same way');
  setSpawnRunner(null);
});

test('every built-in and config provider is visible in the registry listing', () => {
  registerBuiltins(tmp());   // builtins read keys from a directory; an empty one leaves them keyless
  const ids = listProviders().map((p) => p.id);
  for (const want of ['nvidia', 'groq', 'cohere', 'openrouter', 'acme-free']) assert.ok(ids.includes(want), want + ' missing from ' + ids.join(','));
});
