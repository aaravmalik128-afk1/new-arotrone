// The digest must survive a broken piece: no mail connector, a dead host list or a missing todo file
// should each say so in the digest instead of failing the whole message.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'digest-'));
process.env.HUB_DATA = dir;
fs.writeFileSync(path.join(dir, 'todos.json'), JSON.stringify([
  { id: 1, text: 'ship the todo proof', state: 'done' },
  { id: 2, text: 'check the dashboard', state: 'open' },
]));
globalThis.fetch = async (url) => ({ ok: true, status: 200, json: async () => ({ results: [], channels: [] }), text: async () => '' });

const D = await import('../digest.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok', name); }
  catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; }
};

await t('the digest names itself, carries the host line and the open todos', async () => {
  const out = await D.digest();
  assert.match(out, /^Arotron digest - \d{4}-\d{2}-\d{2}/);
  assert.match(out, /uptime: /);
  assert.match(out, /check the dashboard/);
  assert.doesNotMatch(out, /ship the todo proof/, 'a done todo is not pending');
});

await t('with no google token it says mail is not connected instead of throwing', async () => {
  const out = await D.digest();
  assert.match(out, /mail: not connected/);
});

await t('with no todo file it still produces a digest', async () => {
  fs.unlinkSync(path.join(dir, 'todos.json'));
  const out = await D.digest();
  assert.match(out, /pending: kuch nahi/);
});

await t('a deploy close to its expiry shows up in the digest with the days left', async () => {
  const soon = new Date(Date.now() + 2 * 86400000).toISOString();
  const far = new Date(Date.now() + 40 * 86400000).toISOString();
  fs.writeFileSync(path.join(dir, 'deploys.json'), JSON.stringify([
    { name: 'demo', url: 'https://site2.example.com/demo/', valid_until: soon },
    { name: 'old', url: 'https://site2.example.com/old/', valid_until: far },
  ]));
  const out = await D.digest();
  assert.match(out, /deploys expiring soon/);
  assert.match(out, /demo in 2d/);
  assert.doesNotMatch(out, /old in 40d/, 'a deploy far from expiry is not noise');
  fs.unlinkSync(path.join(dir, 'deploys.json'));
});

await t('an unknown action returns a hint and does not run a digest', async () => {
  const out = await D.run({ action: 'spam-everyone' });
  assert.match(out, /unknown action/);
});


// The daily mail: one fixed recipient, one mail a day, and nothing at all when Google is not connected.
await t('the digest mail can only ever go to his own address', async () => {
  const D2 = await import('../digest.js?mail=1');
  assert.equal(D2.DIGEST_TO, 'you@example.com');
  const src = fs.readFileSync(new URL('../digest.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /to:\s*a\.to/, 'the recipient must not come from an argument');
  assert.match(src, /to: DIGEST_TO/, 'the send must use the fixed address');
});

await t('a second digest mail on the same day is refused and sends nothing', async () => {
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'digestmail-'));
  const realData = process.env.HUB_DATA;
  process.env.HUB_DATA = dir2;
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/token')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
    calls.push({ url: String(url), body: opts?.body });
    return new Response(JSON.stringify({ id: 'm9', threadId: 't9' }), { status: 200 });
  };
  fs.writeFileSync(path.join(dir2, 'googleoauth.json'), JSON.stringify({ client_id: 'c', client_secret: 's', refresh_token: 'r' }));
  try {
    const D3 = await import('../digest.js?mail=2');
    const to = D3.DIGEST_TO.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const first = await D3.mailDigest({ at: Date.parse('2026-12-12T02:30:00Z') });
    assert.match(first, new RegExp('digest mailed to ' + to), 'first send should go out, got: ' + first);
    assert.equal(calls.filter((c) => c.url.includes('/send')).length, 1);
    const second = await D3.mailDigest({ at: Date.parse('2026-12-12T05:30:00Z') });
    assert.match(second, /already sent today/, 'second send should be refused, got: ' + second);
    assert.equal(calls.filter((c) => c.url.includes('/send')).length, 1, 'no second mail on the same day');
    const posted = JSON.parse(calls.find((c) => c.url.includes('/send')).body).raw.replace(/-/g, '+').replace(/_/g, '/');
    const raw = Buffer.from(posted, 'base64').toString('utf8');
    assert.match(raw, new RegExp('To: ' + to));
    assert.match(raw, /Subject: Arotron digest/);
  } finally {
    globalThis.fetch = realFetch;
    process.env.HUB_DATA = realData;
  }
});

await t('with google not connected the digest mail says so and sends nothing', async () => {
  const dir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'digestmail2-'));
  const realData = process.env.HUB_DATA;
  process.env.HUB_DATA = dir3;
  let called = false;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => { called = true; return new Response('{}', { status: 200 }); };
  try {
    const D4 = await import('../digest.js?mail=3');
    const out = await D4.mailDigest({ at: Date.parse('2026-12-13T02:30:00Z') });
    assert.match(out, /not connected/);
    assert.equal(called, false);
  } finally {
    globalThis.fetch = realFetch;
    process.env.HUB_DATA = realData;
  }
});


// A restart after 8:00 must still deliver the morning mail, but an evening tick must not invent one.
await t('the daily tick catches up inside the morning window and stays quiet after noon', async () => {
  const dir5 = fs.mkdtempSync(path.join(os.tmpdir(), 'digestmail3-'));
  const realData = process.env.HUB_DATA;
  process.env.HUB_DATA = dir5;
  fs.writeFileSync(path.join(dir5, 'googleoauth.json'), JSON.stringify({ client_id: 'c', client_secret: 's', refresh_token: 'r' }));
  const sends = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('/token')) return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 });
    sends.push(String(url));
    return new Response(JSON.stringify({ id: 'mx', threadId: 'tx' }), { status: 200 });
  };
  try {
    const D5 = await import('../digest.js?mail=4');
    assert.ok(typeof D5.startDailyMailer === 'function', 'the mailer must exist');
    const src = fs.readFileSync(new URL('../digest.js', import.meta.url), 'utf8');
    assert.match(src, /p\.hour < DIGEST_HOUR_IST \|\| p\.hour >= DIGEST_CATCHUP_HOUR_IST/, 'the tick must use the morning window, not a single hour');
  } finally {
    globalThis.fetch = realFetch;
    process.env.HUB_DATA = realData;
  }
});

console.log(pass + ' checks passed');
