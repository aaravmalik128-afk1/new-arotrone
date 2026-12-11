// Chat channels: the adapter contract, and the shared answer path.
// Run: node test/channel.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-channel-data-'));
process.env.HUB_WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-channel-work-'));
globalThis.__HUBKEYS = {};
delete process.env.TG_TOKEN_FILE;

const ch = await import('../channel.js');
const { telegram } = await import('../adapters/telegram.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);

// ---- the contract ----
assert.throws(() => ch.registerAdapter({}), /needs an id/);
assert.throws(() => ch.registerAdapter({ id: 'bad id' }), /simple slug/);
assert.throws(() => ch.registerAdapter({ id: 'x' }), /needs sendText/);
assert.strictEqual(ch.getAdapter('nope'), null);
ok('an adapter without an id, with a bad id or without sendText is refused');

assert.strictEqual(telegram.id, 'telegram');
assert.strictEqual(telegram.caps.buttons, true);
assert.strictEqual(telegram.caps.files, true);
assert.ok(ch.adaptersWith('buttons').includes(telegram));
assert.ok(!ch.adaptersWith('video').length);
ok('the Telegram adapter declares what it can do, and the registry can be queried by capability');

// ---- inbound shape ----
let inb = ch.normalizeInbound({ platform: 'telegram', chat_id: 42, user_id: 7, text: ' hello ' });
assert.deepStrictEqual([inb.platform, inb.chat.id, inb.user.id, inb.text], ['telegram', '42', '7', 'hello']);
assert.match(ch.normalizeInbound({ platform: 'telegram' }).error, /no chat id/);
assert.match(ch.normalizeInbound({ platform: 'telegram', chat_id: 1 }).error, /empty message/);
assert.match(ch.normalizeInbound({ chat_id: 1, text: 'x' }).error, /no platform/);
ok('one inbound shape for every platform, with the missing pieces named');

// ---- the shared answer path, with a fake agent ----
const sent = [];
const fake = {
  id: 'fake', name: 'Fake', caps: { text: true, buttons: true },
  async sendText(chatId, text, opts = {}) { sent.push({ chatId, text, opts }); return true; },
};
ch.registerAdapter(fake);
const sessions = new Map();
const sessionFor = (i) => { const k = i.platform + ':' + i.user.id; if (!sessions.has(k)) sessions.set(k, { key: k, listeners: [] }); return sessions.get(k); };
const deps = {
  sessionFor,
  converse: async (session, text) => { for (const f of session.listeners) f('chal raha hu'); return { reply: 'kaam ho gaya: ' + text, providers: ['p:1ms'], toolCalls: 2 }; },
  takeClarify: (s) => { const c = s.clarify; delete s.clarify; return c || null; },
  clarifyKeyboard: (c) => ({ inline_keyboard: c.options.map((o, i) => [{ text: o, callback_data: 'cl:' + i }]) }),
};
const out = await ch.answer(ch.normalizeInbound({ platform: 'fake', chat_id: 1, user_id: 9, text: 'report banao' }), deps);
assert.strictEqual(out.reply, 'kaam ho gaya: report banao');
assert.deepStrictEqual(sent.map((s) => s.text), ['chal raha hu', 'kaam ho gaya: report banao']);
assert.strictEqual(sessions.get('fake:9').listeners.length, 0, 'the listener is removed after the turn');
ok('one inbound message runs the agent, streams its progress line and sends the reply, then detaches');

// a second person gets their own session
await ch.answer(ch.normalizeInbound({ platform: 'fake', chat_id: 2, user_id: 10, text: 'hi' }), deps);
assert.strictEqual(sessions.size, 2);
assert.notStrictEqual(sessions.get('fake:9'), sessions.get('fake:10'));
ok('two people on the same channel never share a session');

// clarify becomes buttons where the platform has them
sent.length = 0;
await ch.answer(ch.normalizeInbound({ platform: 'fake', chat_id: 1, user_id: 9, text: 'x' }), { ...deps, converse: async (s) => { s.clarify = { question: 'Kaunsa?', options: ['PDF', 'DOCX'] }; return { reply: 'pooch liya' }; } });
const q = sent.find((s) => s.text === 'Kaunsa?');
assert.ok(q, 'the question was sent');
assert.strictEqual(q.opts.keyboard.inline_keyboard.length, 2);
ok('a pending question is sent with buttons on a platform that has them');

// an adapter without buttons gets the plain question
const plain = { id: 'plain', caps: { text: true }, async sendText(c, t) { sent.push({ chatId: c, text: t, opts: {} }); } };
ch.registerAdapter(plain);
sent.length = 0;
await ch.answer(ch.normalizeInbound({ platform: 'plain', chat_id: 3, user_id: 11, text: 'x' }), { ...deps, converse: async (s) => { s.clarify = { question: 'Kaunsa?', options: ['A', 'B'] }; return { reply: 'ok' }; } });
const pq = sent.find((s) => s.text === 'Kaunsa?');
assert.deepStrictEqual(pq.opts, {}, 'no keyboard on a text-only channel');
ok('a text-only channel gets the same question without buttons');

// failures are reported, and the listener is still detached
sent.length = 0;
const bad = await ch.answer(ch.normalizeInbound({ platform: 'fake', chat_id: 1, user_id: 9, text: 'boom' }), { ...deps, converse: async () => { throw new Error('provider died'); } });
assert.match(bad.error, /provider died/);
assert.ok(sent.some((s) => /Error: provider died/.test(s.text)));
assert.strictEqual(sessions.get('fake:9').listeners.length, 0);
ok('a failed turn is reported to the person and still detaches the listener');

// unknown platform and unwired deps are refused, not thrown
assert.match((await ch.answer(ch.normalizeInbound({ platform: 'nosuch', chat_id: 1, text: 'x' }), deps)).error, /no adapter for nosuch/);
assert.match((await ch.answer(ch.normalizeInbound({ platform: 'fake', chat_id: 1, text: 'x' }), {})).error, /not wired/);
ok('an unknown platform and an unwired channel return an error instead of throwing');

// ---- the telegram adapter, with the wire stubbed ----
const calls = [];
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url: String(url), body: JSON.parse(opts.body || '{}') });
  return new Response(JSON.stringify({ ok: true, result: { message_id: calls.length } }), { status: 200, headers: { 'content-type': 'application/json' } });
};
globalThis.__HUBKEYS = { tg: 'tok' };
await telegram.sendText('42', 'hello');
await telegram.sendKeyboard ? null : null;
await telegram.sendTyping('42');
assert.match(calls[0].url, /\/sendMessage$/);
assert.strictEqual(calls[0].body.chat_id, '42');
assert.match(calls[1].url, /\/sendChatAction$/);
assert.strictEqual(telegram.live(), true);
globalThis.__HUBKEYS = {};
assert.strictEqual(telegram.live(), false);
await assert.rejects(() => telegram.sendText('42', 'x'), /token is not available/);
ok('the telegram adapter sends text and typing, reports itself live only with a token, and refuses without one');

const status = ch.channelStatus();
assert.ok(status.find((s) => s.id === 'telegram'));
assert.ok(status.find((s) => s.id === 'telegram').caps.buttons);
console.log('  ok ' + ++n + ' - channelStatus reports each channel and what it can do');

console.log('\nchannel: ' + n + ' checks passed');
