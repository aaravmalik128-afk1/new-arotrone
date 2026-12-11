// The HTTP channel is a public door: these checks are the ones that stop a blank sender id from
// becoming the admin, and stop the hook from running at all when the hub has no owner id.
import assert from 'node:assert/strict';
import { normalizeInbound, roleFor } from '../channel.js';

const ok = (name, fn) => { try { fn(); console.log('ok ' + name); } catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

ok('a blank user_id is refused, not turned into a default', () => {
  const r = normalizeInbound({ platform: 'http', chat_id: '42', user_id: '', text: 'hi' });
  assert.equal(r.error, 'no user id');
});
ok('a missing user_id with no chat id is refused', () => {
  const r = normalizeInbound({ platform: 'http', text: 'hi' });
  assert.equal(r.error, 'no chat id');
});
ok('user_id falling back to chat_id still carries a real id', () => {
  const r = normalizeInbound({ platform: 'http', chat_id: '42', text: 'hi' });
  assert.equal(r.user.id, '42');
});
ok('an empty id never matches an unset owner id', () => {
  assert.equal(roleFor('', ''), 'user');
  assert.equal(roleFor('', undefined), 'user');
  assert.equal(roleFor(undefined, '7'), 'user');
  assert.equal(roleFor('   ', '   '), 'user');
});
ok('only the exact owner id is admin', () => {
  assert.equal(roleFor('7', '7'), 'admin');
  assert.equal(roleFor('7 ', '7'), 'admin');
  assert.equal(roleFor('8', '7'), 'user');
});
console.log('channel-auth: done');
