// The Slack connector. The guards are the point: with no token it must not touch the network, a typo in
// a channel name must never post anywhere, and the whole method surface is an allowlist that cannot
// delete, archive, invite or change the workspace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slack-'));
process.env.HUB_DATA = dir;
const S = await import('../slack.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok', name); }
  catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; }
};

const TOKEN = 'xoxb-test-token-value';
const writeToken = (v = TOKEN) => fs.writeFileSync(path.join(dir, 'slacktoken'), v);

let calls = [];
const stub = (handler) => {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    calls.push({ url: u, method: String(u).split('/api/')[1] || '', verb: (opts.method || 'GET').toUpperCase(), body: String(opts.body || '') });
    const body = handler(u, opts);
    return { ok: body.ok !== false, status: body.status || 200, json: async () => body.json };
  };
};

const channelsJson = {
  ok: true,
  channels: [
    { id: 'C0CSFHY4CDN', name: 'all-arotron', is_member: true },
    { id: 'C0CRFTWG2AH', name: 'new-channel', is_member: false },
  ],
};

await t('with no token it says so and never touches the network', async () => {
  try { fs.unlinkSync(path.join(dir, 'slacktoken')); } catch {}
  stub(() => ({ json: {} }));
  const out = await S.run({ action: 'channels' });
  assert.match(out, /not connected/);
  assert.equal(calls.length, 0);
});

await t('the method surface is an allowlist with no delete, archive, invite or kick', async () => {
  for (const bad of ['chat.delete', 'conversations.archive', 'conversations.invite', 'conversations.kick', 'admin.users.list', 'chat.update']) {
    assert.equal(S.ALLOWED.has(bad), false, bad + ' must not be callable');
  }
  writeToken();
  stub(() => ({ json: {} }));
  await assert.rejects(() => S.api('chat.delete', { channel: 'C0CSFHY4CDN', ts: '1' }), /not allowed/);
  assert.equal(calls.length, 0);
});

await t('a post with no text never reaches Slack', async () => {
  writeToken();
  stub(() => ({ json: channelsJson }));
  const out = await S.run({ action: 'post', channel: 'all-arotron', text: '   ' });
  assert.match(out, /needs the message text/);
  assert.equal(calls.length, 0);
});

await t('a channel name that does not exist is refused before any message call', async () => {
  writeToken();
  stub(() => ({ json: channelsJson }));
  const out = await S.run({ action: 'post', channel: 'ranndom-typo', text: 'hello' });
  assert.match(out, /no channel named "ranndom-typo"/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'conversations.list');
});

await t('an empty channel is refused with a question, not a guess', async () => {
  writeToken();
  stub(() => ({ json: channelsJson }));
  const out = await S.run({ action: 'post', text: 'hello' });
  assert.match(out, /which channel/);
  assert.equal(calls.length, 0);
});

await t('a real post resolves the name, posts only to that channel id, and returns the ts', async () => {
  writeToken();
  stub((u) => (u.includes('chat.postMessage')
    ? { json: { ok: true, ts: '1796973855.940969', channel: 'C0CSFHY4CDN' } }
    : u.includes('chat.getPermalink')
      ? { json: { ok: true, permalink: 'https://arotron.slack.com/archives/C0CSFHY4CDN/p1796973855940969' } }
      : { json: channelsJson }));
  const out = await S.run({ action: 'post', channel: '#all-arotron', text: 'Arow here' });
  assert.match(out, /posted to #all-arotron \(C0CSFHY4CDN\) at ts=1796973855.940969/);
  assert.match(out, /arotron\.slack\.com\/archives/);
  const post = calls.find((c) => c.method === 'chat.postMessage');
  assert.ok(post, 'chat.postMessage was called');
  assert.match(post.body, /channel=C0CSFHY4CDN/);
  assert.match(post.body, /text=Arow\+here/);
  assert.equal(calls.filter((c) => c.method === 'chat.postMessage').length, 1);
  assert.ok(calls.every((c) => S.ALLOWED.has(c.method)), 'only allowlisted methods were used');
  assert.ok(!out.includes(TOKEN), 'the token never appears in the reply');
});

await t('reading a channel it is not in says so instead of failing silently', async () => {
  writeToken();
  stub(() => ({ json: channelsJson }));
  const out = await S.run({ action: 'history', channel: 'new-channel' });
  assert.match(out, /not in #new-channel/);
  assert.equal(calls.filter((c) => c.method === 'conversations.history').length, 0, 'no history call for a channel it is not in');
});

await t('history clamps the count and renders oldest first with the real text', async () => {
  writeToken();
  stub((u) => (u.includes('conversations.history')
    ? { json: { ok: true, messages: [
      { ts: '1796973860.000100', user: 'U0CRG20SA77', text: 'second' },
      { ts: '1796973855.940969', user: 'U0CRG20SA77', text: 'first message' },
    ] } }
    : { json: channelsJson }));
  const out = await S.run({ action: 'history', channel: 'all-arotron', count: 9999 });
  assert.match(calls.find((c) => c.method === 'conversations.history').body, /limit=50/);
  const lines = out.trim().split('\n');
  assert.match(lines[1], /first message$/);
  assert.match(lines[2], /second$/);
});

await t("Slack's own error is passed through, not swallowed", async () => {
  writeToken();
  stub((u) => (u.includes('chat.postMessage') ? { json: { ok: false, error: 'channel_not_found' } } : { json: channelsJson }));
  const out = await S.run({ action: 'post', channel: 'all-arotron', text: 'hi' });
  assert.match(out, /channel_not_found/);
});

await t('an unknown action never reaches the network', async () => {
  writeToken();
  stub(() => ({ json: channelsJson }));
  const out = await S.run({ action: 'archive-everything' });
  assert.match(out, /unknown action/);
  assert.equal(calls.length, 0);
});

console.log(pass + ' checks passed');
