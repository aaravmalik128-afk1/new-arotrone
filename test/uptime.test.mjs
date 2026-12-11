// The uptime watch. The guards are the point: it can only ever probe the hosts on its own list (so it can
// never be pointed at some other URL), a timeout is reported as a timeout instead of hanging, and every
// check leaves a record so a "down" answer can be traced to a time.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uptime-'));
process.env.HUB_DATA = dir;
const U = await import('../uptime.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok', name); }
  catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; }
};

let calls = [];
const stub = (handler) => {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    calls.push(String(url));
    return handler(String(url));
  };
};

await t('only the hosts on the watch list are ever fetched', async () => {
  stub(() => ({ status: 200, ok: true }));
  await U.check();
  assert.equal(calls.length, U.HOSTS.length);
  for (const u of calls) assert.ok(U.allowed(u), u + ' must be on the list');
  assert.equal(U.allowed('https://example.com/'), false);
});

await t('a host that answers 500 is reported as down, not up', async () => {
  stub((u) => ({ status: u.includes('netlify') ? 500 : 200, ok: !u.includes('netlify') }));
  const out = await U.check();
  assert.match(out, /DOWN netlify/);
  assert.match(out, /http 500/);
});

await t('a refused connection is reported with its reason, not thrown', async () => {
  stub(() => { throw new Error('getaddrinfo ENOTFOUND'); });
  const out = await U.check();
  assert.match(out, /0\/11 up|DOWN/);
  assert.match(out, /ENOTFOUND/);
});

await t('every check leaves a record with a time, so a down answer can be traced', async () => {
  stub(() => ({ status: 200, ok: true }));
  await U.check();
  const rec = JSON.parse(fs.readFileSync(path.join(dir, 'uptime.json'), 'utf8'));
  assert.ok(rec.length >= U.HOSTS.length);
  assert.match(rec[0].at, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(rec[0].ok, true);
});

await t('the list action reads the newest check only', async () => {
  const out = U.list();
  assert.match(out, /last check/);
  assert.match(out, /alwaysdata/);
});

await t('an unknown action never probes anything', async () => {
  stub(() => ({ status: 200, ok: true }));
  const out = await U.run({ action: 'ddos' });
  assert.match(out, /unknown action/);
  assert.equal(calls.length, 0);
});

await t('a timeout is reported as a timeout', async () => {
  globalThis.fetch = async () => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; };
  const out = await U.check();
  assert.match(out, /timeout after 15s/);
});

console.log(pass + ' checks passed');
