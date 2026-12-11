// The shared job state: statuses, checkpoints, failure classes, retry, restart, parking on his answer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobstate-'));
process.env.HUB_DATA = dir;

const J = await import('../jobstate.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok ' + name); }
  catch (e) { console.log('FAIL ' + name, e.message); process.exitCode = 1; }
};

await t('a new job starts queued with no checkpoint and no attempts', () => {
  const j = J.makeJob({ id: 'a1', task: 'ship it' });
  assert.equal(j.status, 'queued');
  assert.equal(j.cp, null);
  assert.equal(j.attempts, 0);
  assert.equal(j.failure, null);
});

await t('a checkpoint remembers the step that finished and what it returned', () => {
  const j = J.makeJob({ id: 'a2' });
  J.checkpoint(j, { step: 4, last: 'read_page https://x', out: 'status 200' });
  assert.equal(j.step, 4);
  assert.equal(J.lastCheckpoint(j).last, 'read_page https://x');
  assert.equal(J.lastCheckpoint(j).out, 'status 200');
  assert.ok(J.lastCheckpoint(j).ts > 0);
});

await t('failures are classified, and only a transient one is retried', () => {
  assert.equal(J.classifyError(new Error('fetch failed')), 'transient');
  assert.equal(J.classifyError('HTTP 503 from provider'), 'transient');
  assert.equal(J.classifyError('permission denied'), 'needs-user');
  assert.equal(J.classifyError('captcha needed'), 'needs-user');
  assert.equal(J.classifyError('no such file: a.txt'), 'permanent');
  const j = J.makeJob({ id: 'a3' });
  j.attempts = 1; j.failure = 'transient';
  assert.equal(J.shouldRetry(j), true);
  j.failure = 'permanent';
  assert.equal(J.shouldRetry(j), false, 'a permanent failure is not retried');
  j.failure = 'needs-user';
  assert.equal(J.shouldRetry(j), false, 'waiting on him is not retried either');
});

await t('the wait doubles and stops after the third attempt', () => {
  assert.deepEqual([1, 2, 3, 4].map(J.backoffMs), [1000, 2000, 4000, 8000]);
  const j = J.makeJob({ id: 'a4' });
  j.failure = 'transient';
  j.attempts = J.MAX_ATTEMPTS;
  assert.equal(J.shouldRetry(j), false, 'no fourth attempt');
});

await t('a parked job keeps its checkpoint and continues when he says yes', () => {
  const j = J.makeJob({ id: 'a5', status: 'running' });
  J.checkpoint(j, { step: 2, last: 'run_shell git push' });
  J.park(j, { question: 'git push chala du?', key: 'run_shell:pattern' });
  assert.equal(j.status, 'parked');
  assert.equal(j.parked.question, 'git push chala du?');
  assert.equal(J.lastCheckpoint(j).step, 2, 'parking does not lose the checkpoint');
  assert.equal(J.answer(j, 'haan karo'), 'yes');
  assert.equal(j.status, 'queued');
  assert.equal(J.answer(j, 'haan'), null, 'the question is answered once');
});

await t('a no fails the job as needs-user instead of silently dropping it', () => {
  const j = J.makeJob({ id: 'a6', status: 'running' });
  J.park(j, { question: 'deploy kar du?' });
  assert.equal(J.answer(j, 'nahi mat karo'), 'no');
  assert.equal(j.status, 'failed');
  assert.equal(j.failure, 'needs-user');
  assert.match(j.error, /he said no/);
});

await t('an unrelated message is not an answer', () => {
  const j = J.makeJob({ id: 'a7', status: 'running' });
  J.park(j, { question: 'deploy?' });
  assert.equal(J.answer(j, 'kya haal hai'), null);
  assert.equal(j.status, 'parked');
});

await t('a cancel stops a running job and a parked one', () => {
  const j = J.makeJob({ id: 'a8', status: 'running' });
  assert.equal(J.cancel(j), true);
  assert.equal(j.status, 'stopped');
  const p = J.makeJob({ id: 'a9', status: 'parked' });
  J.cancel(p);
  assert.equal(p.status, 'stopped');
});

await t('a record that was running when the process died comes back interrupted, not running', () => {
  const rec = J.toRecord(J.makeJob({ id: 'b1', status: 'running', task: 'x' }));
  const back = J.fromRecord(rec);
  assert.equal(back.status, 'interrupted');
  assert.match(back.summary, /process restarted at step 0/);
  const done = J.fromRecord(J.toRecord(J.finish(J.makeJob({ id: 'b2' }), { summary: 'all good' })));
  assert.equal(done.status, 'done');
  assert.equal(done.summary, 'all good');
});

await t('the store writes whole files, reads them back, and keeps only the last N', () => {
  const s = J.store(path.join(dir, 'jobs.json'), { cap: 3 });
  assert.deepEqual(s.read(), []);
  for (const id of ['1', '2', '3', '4']) s.write([...s.read(), { id }]);
  assert.deepEqual(s.read().map((r) => r.id), ['2', '3', '4']);
  assert.ok(!fs.existsSync(path.join(dir, 'jobs.json.tmp')), 'no half-written file is left behind');
  assert.equal(s.write(Array.from({ length: 5 }, (_, i) => ({ id: String(i) }))).count, 3);
});

await t('every runner can describe a job the same way', () => {
  const j = J.makeJob({ id: 'c1', task: 'deploy the site' });
  j.step = 3; j.attempts = 2; j.failure = 'transient';
  assert.match(J.describeJob(j), /^c1 \| \[queued\] \| deploy the site \| step 3 \| attempt 2 \| transient$/);
  assert.equal(J.describeJob(null), '(no job)');
});

console.log(pass + ' job state checks passed');
