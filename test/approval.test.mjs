// The approval gate at the tool boundary.
//
// What this pins: a hardline command is never run and is not even held, a destructive one is held for
// /approve or /deny (or refused when approvals are set to deny, or allowed under yolo), the exact-text
// allowlist still wins, a control tool is asked in chat and remembered for the session once he says yes,
// and a call that is not dangerous comes back exactly as it did before the gate existed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'approval-'));
process.env.HUB_DATA = dir;

const A = await import('../approval.js');
const R = await import('../toolregistry.js');
const C = await import('../control.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok ' + name); }
  catch (e) { console.log('FAIL ' + name, e.message); process.exitCode = 1; }
};

// The session object is passed in whole: the gate writes the pending question onto it, and a copy would
// hide that from the test.
const ctx = (session = { key: 'admin' }, over = {}) => ({ kind: 'chat', root: dir, env: process.env, sid: 'chat', session, host: { hub: null }, ...over });

await t('a hardline command is refused, not held', async () => {
  const out = A.approvalGate('run_shell', { cmd: 'rm -rf /' }, ctx());
  assert.match(String(out), /refused: delete the filesystem root/);
  assert.equal(C.heldList().length, 0, 'a hardline block never reaches /approve');
  assert.match(String(out), /never run/, 'and it says so, so the model stops retrying');
});

await t('formatting a disk and a fork bomb are hardline too', async () => {
  assert.match(String(A.approvalGate('run_shell', { cmd: 'mkfs.ext4 /dev/sda1' }, ctx())), /refused: format a filesystem/);
  assert.match(String(A.approvalGate('run_shell', { cmd: ':(){ :|:& };:' }, ctx())), /refused: fork bomb/);
});

await t('a destructive command is held and names the id he can approve', async () => {
  const out = A.approvalGate('run_shell', { cmd: 'git push origin main' }, ctx());
  assert.match(String(out), /held for approval #[0-9a-f]{6}: push to a remote/);
  assert.match(String(out), /\/approve [0-9a-f]{6}/);
  assert.equal(C.heldList().length, 1);
  assert.equal(C.heldList()[0].cmd, 'git push origin main');
});

await t('yolo runs it, deny refuses it, and neither holds anything', async () => {
  C.set('yolo', true);
  assert.equal(A.approvalGate('run_shell', { cmd: 'git push origin main' }, ctx()), null);
  C.set('yolo', false);
  C.set('approvals', 'deny');
  assert.match(String(A.approvalGate('run_shell', { cmd: 'git push origin main' }, ctx())), /approvals are set to deny/);
  C.set('approvals', 'ask');
  assert.equal(C.heldList().length, 1, 'the held command from before is still the only one');
});

await t('the exact-text allowlist still wins, and a near miss still asks', async () => {
  assert.ok(C.allowAdd('git push origin main').item);
  assert.equal(A.approvalGate('run_shell', { cmd: 'git push origin main' }, ctx()), null);
  assert.match(String(A.approvalGate('run_shell', { cmd: 'git push origin main --force' }, ctx())), /held for approval/);
});

await t('a command that is not dangerous is untouched', async () => {
  assert.equal(A.approvalGate('run_shell', { cmd: 'node --version' }, ctx()), null);
  assert.equal(A.approvalGate('run_shell', { cmd: 'rm -rf node_modules' }, ctx()) !== null, true, 'a recursive delete still asks');
  assert.equal(A.approvalGate('read_file', { path: 'a.txt' }, ctx()), null);
  assert.equal(A.approvalGate('write_file', { path: 'a.txt', content: 'x' }, ctx()), null);
  assert.equal(A.approvalGate('web_search', { query: 'x' }, ctx()), null);
});

await t('a control tool is asked in chat, then remembered for the session once he says yes', async () => {
  const s = { key: 'admin' };
  const c = ctx(s);
  const out = A.approvalGate('hook_add', { name: 'x' }, c);
  assert.match(String(out), /waiting for his approval: changes the hub/);
  assert.deepEqual(s.clarify.options, ['Haan, karo', 'Nahi, mat karo'], 'he is asked with two buttons');
  assert.equal(A.noteReply(s, 'haan karo'), 'approved');
  assert.equal(A.approvalGate('hook_add', { name: 'x' }, c), null, 'the same tool runs now');
  assert.equal(A.approvalGate('mcp_add', { name: 'y' }, c) !== null, true, 'a different control tool still asks');
});

await t('a no throws the pending question away and asks again next time', async () => {
  const s = { key: 'admin' };
  const c = ctx(s);
  A.approvalGate('pair_approve', { id: '1' }, c);
  assert.equal(A.noteReply(s, 'nahi mat karo'), 'denied');
  assert.equal(s.pendingApproval, undefined);
  assert.match(String(A.approvalGate('pair_approve', { id: '1' }, c)), /waiting for his approval/);
});

await t('an ordinary reply is not read as a yes or a no', async () => {
  const s = { key: 'admin' };
  A.approvalGate('webhook_add', { name: 'z' }, ctx(s));
  assert.equal(A.noteReply(s, 'kya haal hai bhai'), null);
  assert.ok(s.pendingApproval, 'the question is still open');
});

await t('the gate is on the one path every tool call takes', async () => {
  const blocked = await R.beforeToolCall('run_shell', { cmd: 'shutdown -h now' }, ctx());
  assert.match(String(blocked), /refused: shut the machine down/);
  const held = await R.beforeToolCall('run_shell', { cmd: 'git push origin dev' }, ctx());
  assert.match(String(held), /held for approval/);
  assert.equal(await R.beforeToolCall('read_file', { path: 'a.txt' }, ctx()), null);
});

console.log(pass + ' approval checks passed');
