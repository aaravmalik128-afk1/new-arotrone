// The parking and retry wiring in the background job runner: the decisions, without a model in the loop.
//
// The loop itself needs a provider, so what is pinned here is every decision it makes around a hold and a
// failure: which tool result counts as "the gate asked him", what a parked job keeps, what the resumed run
// is told, and that a parked job only answers to the owner who owns it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobpark-'));
process.env.HUB_DATA = dir;
process.env.HUB_WORK = path.join(dir, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });

const A = await import('../agent.js');
const J = await import('../jobstate.js');

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok ' + name); }
  catch (e) { console.log('FAIL ' + name, e.message); process.exitCode = 1; }
};

await t('the two gate messages count as a hold, an ordinary result does not', () => {
  assert.equal(A.isHoldResult('held for approval #a1b2c3: push to a remote - "git push". Nothing ran.'), true);
  assert.equal(A.isHoldResult('waiting for his approval: changes the hub\'s own configuration (hook_add). Nothing ran.'), true);
  assert.equal(A.isHoldResult('wrote notes.txt (12 bytes)'), false);
  assert.equal(A.isHoldResult('error: path outside work dir'), false);
  assert.equal(A.isHoldResult(undefined), false);
});

await t('a parked job keeps its checkpoint, so the resume has somewhere to start', () => {
  const job = J.makeJob({ id: 'p1', owner: 'admin', task: 'ship the site', status: 'running' });
  J.checkpoint(job, { step: 7, last: 'run_shell git push', out: 'held for approval' });
  J.park(job, { question: 'held for approval #a1b2c3: push to a remote', key: job.id });
  assert.equal(job.status, 'parked');
  assert.equal(J.lastCheckpoint(job).step, 7, 'parking does not lose the step');
  assert.match(J.describeJob(job), /waiting for him/);
});

await t('the resumed run is told what he approved, where it stopped, and not to redo it', () => {
  const job = J.makeJob({ id: 'p2', owner: 'admin', task: 'ship it', status: 'running' });
  J.checkpoint(job, { step: 7, last: 'run_shell git push' });
  J.park(job, { question: 'held for approval #a1b2c3: push to a remote' });
  const note = A.parkedResumeNote(job);
  assert.match(note, /^\[resume\] He approved the step that was waiting \(held for approval #a1b2c3/);
  assert.match(note, /You were at step 7/);
  assert.match(note, /last action: run_shell git push/);
  assert.match(note, /Check the current state first/);
});

await t('only the owner answers his own parked job', () => {
  const job = J.makeJob({ id: 'p3', owner: 'admin', task: 'x', status: 'parked' });
  job.parked = { question: 'deploy?', key: 'p3' };
  A.ALL_JOBS.set(job.id, job);
  assert.deepEqual(A.answerParkedJobs({ key: 'someone-else', role: 'user' }, 'haan'), [], 'a different session cannot answer it');
  assert.equal(job.status, 'parked');
  assert.deepEqual(A.answerParkedJobs({ key: 'admin', role: 'admin' }, 'kya haal hai'), [], 'a message that is not an answer leaves it parked');
  assert.equal(job.status, 'parked');
  const said = A.answerParkedJobs({ key: 'admin', role: 'admin' }, 'nahi mat karo');
  assert.deepEqual(said, ['job #p3: stopped, he said no']);
  assert.equal(job.status, 'failed');
  assert.equal(job.failure, 'needs-user', 'a no is not retried');
  A.ALL_JOBS.delete(job.id);
});

await t('a transient failure is retried, a permanent one and a needs-him one are not', () => {
  const job = J.makeJob({ id: 'r1', status: 'running' });
  job.failure = J.classifyError(new Error('fetch failed'));
  job.attempts = 1;
  assert.equal(J.shouldRetry(job), true, 'a dropped connection is worth one more try');
  job.attempts = J.MAX_ATTEMPTS;
  assert.equal(J.shouldRetry(job), false, 'but not a fourth time');
  job.attempts = 1; job.failure = J.classifyError('no such file: a.txt');
  assert.equal(J.shouldRetry(job), false);
  job.failure = J.classifyError('permission denied');
  assert.equal(J.shouldRetry(job), false);
});

console.log(pass + ' parking checks passed');
