import assert from 'node:assert'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'origin-')); fs.mkdirSync(path.join(tmp, 'plugins'), { recursive: true });
process.env.HUB_DATA = tmp; process.env.HUB_WORK = tmp;
const A = await import('../agent.js');
const W = await import('../webhook.js');
// A webhook turn may not touch the box or the trust state; his own turns may.
for (const t of ['hook_add', 'mcp_add', 'pair_approve', 'pair_deny', 'worktree_prune', 'hub_restore', 'run_shell', 'write_file', 'start_job', 'webhook_add', 'browser_type', 'submit_form']) {
  assert.equal(A.originDeny(t, 'webhook:abc123'), true, 'webhook must be refused: ' + t);
  assert.equal(A.originDeny(t, 'owner:web'), false, 'his own turn keeps: ' + t);
  assert.equal(A.originDeny(t, 'user:555'), false, 'a paired user is handled by the user rules, not this one: ' + t);
}
for (const t of ['read_page', 'web_search', 'hub_logs', 'memory', 'weather', 'describe_image']) {
  assert.equal(A.originDeny(t, 'webhook:abc123'), false, 'webhook keeps read-only work: ' + t);
}
// Secret is always generated, and a replayed event id is recognised.
const w = W.addWebhook({ name: 'sec' });
assert.ok(w.secret && w.secret.length >= 20, 'every endpoint gets a secret');
// The secret is a credential: it must not sit in the file a backup archives.
const reg = fs.readFileSync(path.join(tmp, 'hubmem', 'webhooks.json'), 'utf8');
assert.ok(!/secret/i.test(reg), 'webhooks.json carries no secret');
assert.equal(W.getWebhook(w.id).secret, w.secret, 'getWebhook still hands the secret to the gate');
assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'hubmem', 'webhook-secrets.json'), 'utf8'))[w.id], w.secret, 'the secret lives in its own file');
assert.equal(W.eventSeen(w.id, 'evt-1'), false);
W.recordEvent(w.id, { a: 1 }, {}, 'evt-1');
assert.equal(W.eventSeen(w.id, 'evt-1'), true, 'the same event id is seen');
assert.equal(W.eventSeen(w.id, 'evt-2'), false);
// The base is whatever the box records, and a quick tunnel is never used as a base.
fs.writeFileSync(path.join(tmp, 'hubmem', 'public_base'), 'https://hub.fixture.test');
assert.equal(W.publicBase(), 'https://hub.fixture.test', 'the recorded base is the one used');
fs.writeFileSync(path.join(tmp, 'hubmem', 'public_base'), 'https://foo.trycloudflare.com');
assert.equal(W.publicBase(), 'http://localhost:8787', 'a tunnel base is refused');
console.log('origin ok');

// The non-owner gate as a decision: a user may use the read-only allow-list and nothing else.
for (const t of ['read_page', 'web_search', 'remember', 'describe_image', 'start_job', 'speak']) {
  assert.equal(A.roleDeny(t, 'user'), false, 'a user keeps: ' + t);
}
for (const t of ['run_shell', 'write_file', 'hook_add', 'mcp_add', 'pair_approve', 'hub_restore', 'webhook_add', 'secret_make']) {
  assert.equal(A.roleDeny(t, 'user'), true, 'a user is refused: ' + t);
  assert.equal(A.roleDeny(t, 'admin'), false, 'admin keeps: ' + t);
}
console.log('role gate ok');
