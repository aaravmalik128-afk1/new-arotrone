// Home channel: where an unattended run reports. Config precedence, last-active fallback, senders.
// Run: node test/homechannel.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-home-'));
process.env.HUB_DATA = tmp;
delete process.env.HUB_HOME_CHAT;
delete process.env.HUB_HOME_PLATFORM;
delete process.env.TG_TOKEN_FILE;
process.env.OWNER_ID = '7581137308';
globalThis.__HUBKEYS = { tg: 'test-token' };

const sent = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('api.telegram.org') && u.includes('/sendMessage')) {
    const b = JSON.parse(opts.body || '{}'); sent.push(b);
    return new Response(JSON.stringify({ ok: true, result: { message_id: sent.length } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  throw new Error('unexpected fetch ' + u);
};

const hc = await import('../homechannel.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);

// 1. no config at all: the hub's own admin chat is the home channel
const d0 = hc.getHomeChannel();
assert.strictEqual(d0.chat_id, '7581137308');
assert.strictEqual(d0.platform, 'telegram');
assert.strictEqual(d0.source, 'hub admin chat');
ok('with nothing configured the home channel is the hub admin chat from OWNER_ID (' + d0.source + ')');

// 2. config file wins over the admin default, and survives a restart (fresh read from disk)
assert.deepStrictEqual(hc.setHomeChannel({ platform: 'telegram', chatId: '-1001234567890' }), { ok: true, platform: 'telegram', chat_id: '-1001234567890' });
const cfgPath = path.join(tmp, 'hubmem', 'home_channel.json');
assert.ok(fs.existsSync(cfgPath), 'config written');
const d1 = hc.getHomeChannel();
assert.strictEqual(d1.chat_id, '-1001234567890');
assert.strictEqual(d1.source, 'config');
ok('a persisted home channel is read back from disk and wins over the admin default');

// 3. env wins over the config file
process.env.HUB_HOME_CHAT = '999000111';
assert.strictEqual(hc.getHomeChannel().chat_id, '999000111');
assert.strictEqual(hc.getHomeChannel().source, 'env');
delete process.env.HUB_HOME_CHAT;
ok('an env override beats the stored config');

// 4. bad config is refused instead of written
assert.match(hc.setHomeChannel({ chatId: '' }).error, /chatId is required/);
assert.match(hc.setHomeChannel({ chatId: 'abc' }).error, /numeric/);
assert.match(hc.setHomeChannel({ platform: 'myspace', chatId: '123456' }).error, /platform must be one of/);
assert.strictEqual(hc.getHomeChannel().chat_id, '-1001234567890', 'the good config is untouched by the refusals');
ok('an empty, non-numeric or unknown-platform home channel is refused and the old one stays');

// 5. sending goes through the telegram sender with the configured chat id
const r1 = await hc.sendHome('subah ka brief taiyaar hai');
assert.strictEqual(r1.delivered, true);
assert.match(r1.via, /telegram/);
assert.strictEqual(sent[0].chat_id, '-1001234567890');
assert.match(sent[0].text, /subah ka brief/);
ok('sendHome delivers through the telegram adapter to the configured chat');

// 6. last active chat: recorded per owner, read back
assert.strictEqual(hc.noteActiveChat('admin', 'telegram', '424242'), true);
assert.deepStrictEqual(hc.lastActiveChat('admin'), { platform: 'telegram', chat_id: '424242' });
assert.strictEqual(hc.lastActiveChat('nobody'), null);
assert.strictEqual(hc.noteActiveChat('admin', 'myspace', '1'), false, 'unknown platform is not recorded');
ok('the last active chat is recorded per owner and an unknown platform is refused');

// 7. fallback: no config and no admin chat -> the last active chat is used
delete process.env.OWNER_ID;
fs.rmSync(cfgPath);
assert.strictEqual(hc.getHomeChannel(), null);
const r2 = await hc.sendHome('late run', { fallback: { platform: 'telegram', chat_id: '424242' } });
assert.strictEqual(r2.delivered, true);
assert.match(r2.via, /last active chat/);
assert.strictEqual(sent[sent.length - 1].chat_id, '424242');
ok('with no configured channel the last active chat is used as the fallback');

// 8. nothing at all: a refusal with a reason, not a throw
const r3 = await hc.sendHome('nowhere', { fallback: null });
assert.strictEqual(r3.delivered, false);
assert.match(r3.reason, /no home channel is configured/);
ok('with no channel and no fallback it returns a reason instead of throwing');

// 9. a telegram error becomes a reason, not an exception
globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, description: 'Forbidden: bot was blocked by the user' }), { status: 403, headers: { 'content-type': 'application/json' } });
process.env.OWNER_ID = '7581137308';
const r4 = await hc.sendHome('blocked');
assert.strictEqual(r4.delivered, false);
assert.match(r4.reason, /blocked by the user/);
ok('a refused telegram send is reported as a reason the scheduler can record');

// 10. status view shows the truth
const st = hc.homeChannelStatus();
assert.strictEqual(st.chat_id, '7581137308');
assert.ok(st.last_active, 'status carries the last active chat');
ok('homeChannelStatus reports the resolved channel and the last active chat');

console.log('\nhome channel: ' + n + ' checks passed');
