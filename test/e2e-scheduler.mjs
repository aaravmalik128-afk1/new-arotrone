// End to end: a scheduled job fires through the real scheduler, the real background runner and the
// real agent loop, and its status is written back honestly. Provider is stubbed.
// Run: node test/e2e-scheduler.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-sched-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
process.env.HUB_TZ = 'Asia/Kolkata';
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key', tg: 'test-token' };

const prompts = [];
const tgSent = [];
let calls = 0;
const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('api.telegram.org') && u.includes('/sendMessage')) { tgSent.push(JSON.parse(opts.body || '{}')); return new Response(JSON.stringify({ ok: true, result: { message_id: tgSent.length } }), { status: 200, headers: { 'content-type': 'application/json' } }); }
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}'); calls++;
    prompts.push(body.messages[body.messages.length - 1].content);
    if (calls === 1) return reply({ content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'list_dir', arguments: JSON.stringify({ path: '.' }) } }] });
    return reply({ content: '', tool_calls: [{ id: 'c2', type: 'function', function: { name: 'finish', arguments: JSON.stringify({ summary: 'Brief banaya: folder dekha, kuch nahi mila.' }) } }] });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const sch = await import('../scheduler.js');
const skills = await import('../skills.js');

// a skill the job attaches
skills.createSkill({ name: 'morning-brief', description: 'Build the morning brief the way he likes it', body: 'Steps.\n\n1. List the work dir.\n2. Report in one short paragraph, no markdown.\n\nPitfall: do not invent items that no tool result showed.' });

const made = sch.scheduleTool({ action: 'create', name: 'Morning brief', prompt: 'banao morning brief', schedule: 'every 1h', skills: ['morning-brief'] }, { owner: 'admin' });
assert.match(made, /scheduled #s\d+/, made);
console.log('ok - schedule created through the tool: ' + made.split('.')[0]);

// force it due, then tick with the real dependencies
const list = sch.listSchedules();
list[0].next_run_at = new Date(Date.now() - 1000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(list));
// stand in for an open chat: bot.js/web.js attach one listener per live conversation, and a
// scheduled run with no listener has nobody to report to.
const adminSession = agent.sessionFor('admin', { role: 'admin' });
const delivered = [];
adminSession.listeners.push((text) => delivered.push(String(text)));

const out = sch.tick({
  startBg: (session, prompt) => agent.startBg(session, prompt, process.env),
  sessionFor: (owner) => agent.sessionFor(owner || 'admin', { role: 'admin' }),
  runningCount: () => 0,
  readSkill: (n) => skills.readSkill(n),
  log: () => {},
}, Date.now());
assert.ok(out.fired.some((f) => f.fired), JSON.stringify(out));
console.log('ok - tick fired the job through the real background runner');

await new Promise((r) => setTimeout(r, 6000));
const rec = sch.getSchedule(list[0].id);
assert.strictEqual(rec.last_status, 'ok', 'status after the run: ' + rec.last_status + ' / ' + rec.last_error);
assert.ok(rec.last_run_at, 'last_run_at recorded');
assert.ok(rec.next_run_at && new Date(rec.next_run_at).getTime() > Date.now(), 'next run advanced');
console.log('ok - the run finished and the record says ok, next run ' + rec.next_run_at);

const ranPrompt = prompts.find((p) => /SCHEDULED TASK/.test(String(p))) || '';
assert.match(ranPrompt, /SKILL morning-brief/, 'the attached skill was injected into the run');
assert.match(ranPrompt, /unattended/, 'the run was told nobody is watching');
console.log('ok - the run prompt carried the skill and the unattended instruction');

assert.ok(delivered.length >= 1, 'the summary reached the open chat');
console.log('ok - the finished summary was delivered to the open chat listener (' + delivered.length + ' lines)');

// Now the honest failure case: the same job fires with nobody listening.
adminSession.listeners.length = 0;
const list2 = sch.listSchedules();
list2[0].next_run_at = new Date(Date.now() - 1000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(list2));
calls = 1; // next model call goes straight to finish
sch.tick({
  startBg: (session, prompt) => agent.startBg(session, prompt, process.env),
  sessionFor: (owner) => agent.sessionFor(owner || 'admin', { role: 'admin' }),
  runningCount: () => 0,
  readSkill: (n) => skills.readSkill(n),
  log: () => {},
}, Date.now());
await new Promise((r) => setTimeout(r, 6000));
const rec2 = sch.getSchedule(list2[0].id);
assert.strictEqual(rec2.last_status, 'delivery_failed', 'unattended run status: ' + rec2.last_status);
assert.match(String(rec2.last_delivery_error), /no chat channel/);
console.log('ok - an unattended fire is recorded as delivery_failed, not ok');

// And the fix: with a home channel configured, the same unattended fire reaches the person.
const home = await import('../homechannel.js');
delete process.env.OWNER_ID;
home.setHomeChannel({ platform: 'telegram', chatId: '-1009876543210' });
const before = tgSent.length;
const list3 = sch.listSchedules();
list3[0].next_run_at = new Date(Date.now() - 1000).toISOString();
fs.writeFileSync(path.join(tmp, 'hubmem', 'schedules.json'), JSON.stringify(list3));
calls = 1;
sch.tick({
  startBg: (session, prompt) => agent.startBg(session, prompt, process.env),
  sessionFor: (owner) => agent.sessionFor(owner || 'admin', { role: 'admin' }),
  runningCount: () => 0,
  readSkill: (n) => skills.readSkill(n),
  deliver: (text, opts) => home.sendHome(text, opts),
  lastChat: (owner) => home.lastActiveChat(owner),
  log: () => {},
}, Date.now());
await new Promise((r) => setTimeout(r, 7000));
const rec3 = sch.getSchedule(list3[0].id);
assert.strictEqual(rec3.last_status, 'ok', 'home-channel run status: ' + rec3.last_status + ' / ' + rec3.last_delivery_error);
assert.ok(tgSent.length > before, 'a telegram message was actually sent');
assert.strictEqual(tgSent[tgSent.length - 1].chat_id, '-1009876543210', 'it went to the configured home chat');
console.log('ok - an unattended fire with a home channel configured reached the person (' + (tgSent.length - before) + ' message, chat ' + tgSent[tgSent.length - 1].chat_id + ')');

const jobs = agent.ALL_JOBS.size;
assert.ok(jobs >= 1, 'the run is in the job registry');
console.log('ok - the fire is an ordinary background job in the registry (' + jobs + ')');

console.log('\ne2e scheduler: all checks passed (' + calls + ' model calls)');
fs.rmSync(tmp, { recursive: true, force: true });
