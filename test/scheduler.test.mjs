// Scheduled jobs: schedule math, one fire per occurrence, catch-up, caps, honest delivery status.
// Run: node test/scheduler.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-sched-'));
process.env.HUB_DATA = tmp;
process.env.HUB_TZ = 'Asia/Kolkata';

const sch = await import('../scheduler.js');
let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' - ' + m); };

// 1. schedule parsing
assert.strictEqual(sch.parseSchedule('30m').kind, 'delay');
assert.strictEqual(sch.parseSchedule('every 2h').kind, 'interval');
assert.strictEqual(sch.parseSchedule('every 2h').ms, 7200000);
assert.strictEqual(sch.parseSchedule('0 9 * * *').kind, 'cron');
assert.strictEqual(sch.parseSchedule('2026-12-11T09:00').kind, 'at');
assert.match(sch.parseSchedule('every 1m').error, /smallest interval/);
assert.match(sch.parseSchedule('nonsense').error, /could not read/);
ok('parses delay, interval, cron and ISO; refuses a 1-minute interval and junk');

// 2. cron math in his timezone: 09:00 IST is 03:30 UTC
const nine = sch.nextCronInstant(sch.parseCron(['0', '9', '*', '*', '*']).fields, Date.UTC(2026, 11, 10, 0, 0, 0), 'Asia/Kolkata');
const p = sch.partsIn(nine, 'Asia/Kolkata');
assert.deepStrictEqual([p.hour, p.minute, p.day], [9, 0, 10], 'first 09:00 IST after 05:30 IST on the 10th is on the 10th: ' + JSON.stringify(p));
const after9 = sch.nextCronInstant(sch.parseCron(['0', '9', '*', '*', '*']).fields, nine, 'Asia/Kolkata');
assert.strictEqual(sch.partsIn(after9, 'Asia/Kolkata').day, 11, 'strictly after, so the next day');
ok('cron resolves in Asia/Kolkata and never returns the same instant twice');

// 3. every 15 minutes and weekdays
const q = sch.parseCron(['*/15', '*', '*', '*', '*']);
assert.deepStrictEqual([...q.fields.minute].sort((a, b) => a - b), [0, 15, 30, 45]);
const wd = sch.parseCron(['30', '8', '*', '*', 'mon-fri']);
assert.deepStrictEqual([...wd.fields.dow].sort((a, b) => a - b), [1, 2, 3, 4, 5]);
assert.match(sch.parseCron(['99', '*', '*', '*', '*']).error, /out of range/);
ok('steps, ranges and weekday names parse; out-of-range refused');

// 4. create and describe
const made = sch.createSchedule({ name: 'Morning brief', prompt: 'summarise my day', schedule: '0 9 * * *', owner: 'admin' });
assert.ok(made.job && made.job.id, JSON.stringify(made));
assert.ok(new Date(made.job.next_run_at).getTime() > Date.now(), 'next run in the future');
assert.match(sch.describe(made.job), /#s1 Morning brief \[next \d{4}-\d{2}-\d{2} 09:00\]/);
ok('create sets a next run and describes itself');

// 5. tick fires a due job once, then not again for the same occurrence
const fired = [];
const deps = {
  startBg: (session, prompt) => { fired.push(prompt); const job = { id: String(fired.length), status: 'done', summary: 'did it' }; return job; },
  sessionFor: () => ({ key: 'admin', listeners: [() => {}] }),
  runningCount: () => 0,
  readSkill: () => '',
  log: () => {},
};
const soon = sch.createSchedule({ name: 'Now', prompt: 'do the thing', schedule: 'every 1h', owner: 'admin' });
const list = sch.listSchedules(); const rec = list.find((j) => j.id === soon.job.id);
rec.next_run_at = new Date(Date.now() - 1000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(list));
const t1 = sch.tick(deps, Date.now());
assert.strictEqual(t1.fired.filter((f) => f.fired).length, 1, JSON.stringify(t1));
const t2 = sch.tick(deps, Date.now());
assert.strictEqual(t2.fired.length, 0, 'the same occurrence cannot fire twice: ' + JSON.stringify(t2));
ok('a due job fires exactly once per occurrence');

// 6. catch-up: three missed hours collapse into one run, not three
const c = sch.createSchedule({ name: 'Hourly', prompt: 'hourly work', schedule: 'every 1h' });
const L2 = sch.listSchedules(); const r2 = L2.find((j) => j.id === c.job.id);
r2.next_run_at = new Date(Date.now() - 3 * 3600000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(L2));
const before = fired.length;
const t3 = sch.tick(deps, Date.now());
assert.strictEqual(fired.length - before, 1, 'one catch-up run only');
assert.strictEqual(t3.fired.find((f) => f.id === c.job.id).catchUp, true, 'marked as a catch-up');
ok('a long gap collapses the backlog into one catch-up run');

// 7. paused jobs never fire
sch.scheduleTool({ action: 'pause', id: c.job.id });
const L3 = sch.listSchedules(); const r3 = L3.find((j) => j.id === c.job.id);
r3.next_run_at = new Date(Date.now() - 1000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(L3));
const before2 = fired.length;
sch.tick(deps, Date.now());
assert.strictEqual(fired.length, before2, 'a paused job stays silent');
ok('paused jobs never fire');

// 8. a one-shot missed past its grace is retired with a reason, not resurrected
const one = sch.createSchedule({ name: 'Once', prompt: 'one time', schedule: '30m' });
const L4 = sch.listSchedules(); const r4 = L4.find((j) => j.id === one.job.id);
r4.next_run_at = new Date(Date.now() - 3 * 3600000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(L4));
const before3 = fired.length;
sch.tick(deps, Date.now());
const after = sch.getSchedule(one.job.id);
assert.strictEqual(fired.length, before3, 'no run for a one-shot that is 3h late');
assert.strictEqual(after.state, 'completed');
assert.match(after.last_error, /past grace/);
ok('a one-shot past grace is retired with a diagnostic');

// 9. the job cap blocks without burning a run, and says so
const capRec = sch.createSchedule({ name: 'Capped', prompt: 'work', schedule: 'every 1h' });
const L5 = sch.listSchedules(); L5.find((j) => j.id === capRec.job.id).next_run_at = new Date(Date.now() - 1000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(L5));
const before4 = fired.length;
const t5 = sch.tick({ ...deps, runningCount: () => 99 }, Date.now());
assert.strictEqual(fired.length, before4, 'no run started at the cap');
assert.strictEqual(t5.fired.find((f) => f.id === capRec.job.id).blocked, 'cap');
assert.strictEqual(sch.getSchedule(capRec.job.id).last_status, 'blocked_config');
ok('job cap blocks the fire and records blocked_config');

// 10. skills are injected into the unattended run
const sk = sch.createSchedule({ name: 'With skill', prompt: 'sign up on the panel', schedule: 'every 1h', skills: ['panel-signup'] });
const L6 = sch.listSchedules(); L6.find((j) => j.id === sk.job.id).next_run_at = new Date(Date.now() - 1000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(L6));
const before5 = fired.length;
sch.tick({ ...deps, readSkill: (nm) => (nm === 'panel-signup' ? 'SKILL BODY: click tr.zA by selector' : '') }, Date.now());
assert.match(fired[before5], /SKILL panel-signup[\s\S]*click tr\.zA by selector/, 'skill text in the run prompt');
assert.match(fired[before5], /SCHEDULED TASK "With skill"/);
ok('attached skills are injected into the scheduled run');

// 11. delivery status is honest: done -> ok, failed -> error, a throwing send -> delivery_failed
async function statusAfter(mutate, label) {
  const j = sch.createSchedule({ name: label, prompt: 'work', schedule: 'every 1h' });
  const L = sch.listSchedules(); L.find((x) => x.id === j.job.id).next_run_at = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(L));
  const job = { id: 'j-' + label, status: 'running', summary: '' };
  let notifyFn = null;
  sch.tick({ ...deps, startBg: () => { const jj = job; setTimeout(() => { mutate(jj); }, 10); const orig = jj.notify; return jj; } }, Date.now());
  await new Promise((r) => setTimeout(r, 2600));
  return sch.getSchedule(j.job.id);
}

async function statusAfterWith(mutate, label, overrides = {}) {
  const j = sch.createSchedule({ name: label, prompt: 'work', schedule: 'every 1h' });
  const L = sch.listSchedules(); L.find((x) => x.id === j.job.id).next_run_at = new Date(Date.now() - 1000).toISOString();
  fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(L));
  const job = { id: 'j2-' + label, status: 'running', summary: '' };
  sch.tick({ ...deps, ...overrides, startBg: () => { setTimeout(() => mutate(job), 10); return job; } }, Date.now());
  await new Promise((r) => setTimeout(r, 2600));
  return sch.getSchedule(j.job.id);
}
const okRec = await statusAfter((j) => { j.status = 'done'; j.summary = 'did it'; }, 'good');
assert.strictEqual(okRec.last_status, 'ok', 'finished run reports ok');
const badRec = await statusAfter((j) => { j.status = 'failed'; j.summary = 'error: no provider'; }, 'bad');
assert.strictEqual(badRec.last_status, 'error', 'failed run reports error');
ok('last_status reflects what actually happened (ok, error)');

// 11b. a run nobody could receive is not reported as delivered
const noChannel = await statusAfterWith((j) => { j.status = 'done'; j.summary = 'did it'; }, 'silent', { sessionFor: () => ({ key: 'admin', listeners: [] }) });
assert.strictEqual(noChannel.last_status, 'delivery_failed', 'no listener means delivery_failed: ' + noChannel.last_status);
assert.match(noChannel.last_delivery_error, /no chat channel/);
ok('a finished run with no channel attached reports delivery_failed');

// 11c. no listener, but a home channel: the run's own finish line reaches the person
const delivered = [];
const home = await statusAfterWith((j) => { j.status = 'done'; j.summary = 'Brief taiyaar hai'; }, 'home', {
  sessionFor: () => ({ key: 'admin', listeners: [] }),
  deliver: async (text) => { delivered.push(text); return { delivered: true, via: 'telegram via config' }; },
  lastChat: () => ({ platform: 'telegram', chat_id: '424242' }),
});
assert.strictEqual(home.last_status, 'ok', 'delivered unattended run is ok: ' + home.last_status + ' / ' + home.last_delivery_error);
assert.match(String(home.last_delivered_via), /telegram/, 'the record says how it was delivered');
assert.deepStrictEqual(home.home_chat, { platform: 'telegram', chat_id: '424242' }, 'the job record keeps the chat it would fall back to');
assert.ok(delivered.some((x) => /Brief taiyaar hai/.test(x)), 'the summary text was delivered: ' + JSON.stringify(delivered));
ok('with no listener the run is delivered through the home channel and recorded ok');

// 11d. the home channel refuses: that is a delivery failure with the real reason
const refused = await statusAfterWith((j) => { j.status = 'done'; j.summary = 'x'; }, 'refused', {
  sessionFor: () => ({ key: 'admin', listeners: [] }),
  deliver: async () => ({ delivered: false, reason: 'telegram said Forbidden: bot was blocked by the user' }),
});
assert.strictEqual(refused.last_status, 'delivery_failed');
assert.match(String(refused.last_delivery_error), /blocked by the user/);
ok('a refused home-channel send is recorded delivery_failed with the sender\'s reason');

// 11e. a run that ends without any line still reports its summary once
const oneLine = [];
await statusAfterWith((j) => { j.status = 'done'; j.summary = 'kuch nahi mila'; }, 'quiet', {
  sessionFor: () => ({ key: 'admin', listeners: [] }),
  deliver: async (text) => { oneLine.push(text); return { delivered: true, via: 'telegram' }; },
});
assert.ok(oneLine.some((x) => /kuch nahi mila/.test(x)), 'the summary of a silent run was still sent: ' + JSON.stringify(oneLine));
ok('a run that produced no lines still sends its summary once');


// 12. tool surface
const t = sch.scheduleTool({ action: 'create', name: 'T', prompt: 'p', schedule: '0 8 * * *' }, { owner: 'admin' });
assert.match(t, /scheduled #s\d+/, t);
assert.match(sch.scheduleTool({ action: 'list' }), /#s\d+ T \[next/);
assert.match(sch.scheduleTool({ action: 'remove', id: sch.listSchedules().pop().id }), /removed/);
assert.match(sch.scheduleTool({ action: 'create', prompt: 'p', schedule: 'every 1m' }), /error: the smallest interval/);
assert.match(sch.scheduleTool({ action: 'create', prompt: 'p', schedule: '1m' }), /scheduled #s\d+/, 'a one-shot delay of a minute is fine (that is a reminder)');
assert.match(sch.scheduleTool({ action: 'create', prompt: 'p', schedule: 'every 1m' }), /error: the smallest interval/);
ok('schedule_job create / list / remove and its errors');

console.log(`\nscheduler: ${n} checks passed`);
fs.rmSync(tmp, { recursive: true, force: true });
