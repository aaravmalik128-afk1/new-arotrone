// A restart must leave a real resume point, and it must still never retry a job on its own.
import assert from 'node:assert/strict';
import fs from 'node:fs';
process.env.HUB_DATA = process.env.HUB_DATA || '/tmp/hdjobresume';
fs.rmSync('/tmp/hdjobresume', { recursive: true, force: true });
const { ALL_JOBS, persistJobs, restoreJobs, resumableJobs, resumeJobs, isRiskyStep } = await import('../agent.js');
let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };

ALL_JOBS.clear();
ALL_JOBS.set('11111111-1', { id: '11111111-1', owner: 'admin', task: 'resize the photo', status: 'running', t0: Date.now(), step: 7, last: 'write_file x', cp: { step: 7, last: 'write_file x', out: 'wrote 900 bytes', ts: Date.now() } });
persistJobs();
const saved = JSON.parse(fs.readFileSync('/tmp/hdjobresume/hubmem/jobs.json', 'utf8'));
assert.equal(saved[0].cp.step, 7); ok('the checkpoint is on disk with the job');
ALL_JOBS.clear();
restoreJobs();
const j = ALL_JOBS.get('11111111-1');
assert.equal(j.status, 'interrupted'); ok('a job that was running is interrupted, not silently resumed');
assert.match(j.summary, /resume point saved, khud continue karega/); ok('the record says where it stopped and that it will continue from there');
assert.equal(j.cp.step, 7); ok('the resume point survives the restore');

// the resume rule: only a job whose recorded steps never changed something outside continues on its own
ok(isRiskyStep('submit_form', '{}'), 'a form submit is a risky step');
ok(isRiskyStep('send_email', '{"to":"x@y"}'), 'a send is a risky step');
ok(isRiskyStep('browser_flow', '{}'), 'a browser flow is a risky step');
ok(!isRiskyStep('browser_open', '{"url":"https://example.com"}'), 'opening a page is not risky');
ok(!isRiskyStep('write_file', '{"path":"/tmp/x.txt"}'), 'writing a local file is not risky');

ALL_JOBS.clear();
ALL_JOBS.set('22222222-1', { id: '22222222-1', status: 'interrupted', owner: 'admin', task: 'read three pages', step: 3, cp: { step: 3, last: 'browser_open x', out: 'ok' } });
ALL_JOBS.set('33333333-1', { id: '33333333-1', status: 'interrupted', owner: 'admin', task: 'sign up somewhere', step: 4, cp: { step: 4, last: 'submit_form x', out: 'ok' }, risky: true });
ALL_JOBS.set('44444444-1', { id: '44444444-1', status: 'interrupted', owner: 'admin', task: 'no checkpoint', step: 0 });
const cand = resumableJobs().map((j) => j.id);
ok(cand.length === 1 && cand[0] === '22222222-1', 'only the safe job with a checkpoint is resumable');
ALL_JOBS.set('33333333-1', { id: '33333333-1', status: 'interrupted', owner: 'admin', task: 'x', step: 4, cp: { step: 4, last: 'submit_form x' }, risky: true }); persistJobs(); ALL_JOBS.clear(); restoreJobs();
ok(/Is job ne pehle koi step kiya hai jo bahar kuch badal sakta hai/.test(ALL_JOBS.get('33333333-1').summary), 'the held-job sentence blames the risky step, not the last action');
const r = resumeJobs(process.env, { cap: 0 });
ok(r.waitingForGoAhead.length === 1 && r.waitingForGoAhead[0].id === '33333333-1', 'the risky job is reported as waiting for his go-ahead');
console.log('jobresume: ' + n + ' checks passed');
