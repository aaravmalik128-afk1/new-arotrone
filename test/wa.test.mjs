// The WhatsApp Cloud API handshake and signature. The guards are the point: a wrong verify token must
// not get the challenge, and an unsigned or forged webhook must never be parsed as a message.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-'));
process.env.HUB_DATA = dir;
const W = await import('../waapp.js');

let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok', name); } catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; } };
const q = (o) => new URLSearchParams(o);

t('the handshake answers only with the right verify token', () => {
  const r = W.handshake(q({ 'hub.mode': 'subscribe', 'hub.verify_token': W.verifyToken(), 'hub.challenge': '42' }));
  assert.equal(r.ok, true); assert.equal(r.body, '42'); assert.equal(r.code, 200);
});

t('a wrong verify token gets no challenge', () => {
  const r = W.handshake(q({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '42' }));
  assert.equal(r.ok, false); assert.equal(r.code, 403); assert.notEqual(r.body, '42');
});

t('a missing verify token gets no challenge', () => {
  const r = W.handshake(q({ 'hub.mode': 'subscribe', 'hub.challenge': '42' }));
  assert.equal(r.ok, false); assert.equal(r.code, 403);
});

t('a mode other than subscribe is refused', () => {
  const r = W.handshake(q({ 'hub.mode': 'unsubscribe', 'hub.verify_token': W.verifyToken(), 'hub.challenge': '42' }));
  assert.equal(r.ok, false);
});

const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: '919999999999', profile: { name: 'Test' } }], messages: [{ id: 'wamid.1', from: '919999999999', type: 'text', timestamp: '1', text: { body: 'hello' } }] } }] }] });
const sign = (b) => 'sha256=' + crypto.createHmac('sha256', W.appSecret()).update(b).digest('hex');

t('a signed webhook verifies and parses to the real message', () => {
  assert.equal(W.verify({ raw: body, signature: sign(body) }).ok, true);
  const msgs = W.parse(JSON.parse(body));
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0].text, 'hello');
  assert.equal(msgs[0].from, '919999999999');
  assert.equal(msgs[0].name, 'Test');
});

t('an unsigned webhook is refused', () => {
  assert.equal(W.verify({ raw: body, signature: '' }).ok, false);
});

t('a forged signature is refused', () => {
  assert.equal(W.verify({ raw: body, signature: 'sha256=deadbeef' }).ok, false);
});

t('a signature over a different body is refused', () => {
  assert.equal(W.verify({ raw: body + ' ', signature: sign(body) }).ok, false);
});

t('a status-only webhook parses to no messages, not to a fake one', () => {
  const st = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: 'wamid.1', status: 'delivered' }] } }] }] });
  assert.deepEqual(W.parse(JSON.parse(st)), []);
});

console.log(pass + ' passed');
