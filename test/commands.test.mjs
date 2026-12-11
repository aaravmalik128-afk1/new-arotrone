// The Telegram menu: 60 commands, each one exercised against the real stores it changes, plus one turn
// through the real agent loop to prove a setting actually reaches the model.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-cmd-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
process.env.HUB_SKILL_NUDGE = '0';
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = {};

const C = await import('../control.js');
const M = await import('../commands.js');
const mem = await import('../memory.js');
const sched = await import('../scheduler.js');

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);
const root = process.env.HUB_WORK;

// ---- the list itself ----
const PAGE_ORDER = 'help new stop status resume model debug restart update approve deny queue steer bg btw reasoning usage platforms profile whoami start topic save retry undo title branch compress rollback discard pause agents goal refine review loop plan moa context sethome personality diff footer mute yolo approvals fast voice busy autoprune memory bundles learn init suggestions blueprint curator kanban reload login'.split(' ');
assert.equal(PAGE_ORDER.length, 60);
assert.deepEqual(Object.keys(M.OUT_OF_SCOPE).sort(), ['debug', 'login', 'restart', 'update', 'usage']);
// The menu has grown past the original 60-command list: five commands were built on top of it
// (allow, and the four the later build added: swarm, grill-me, automation, skill), and the five the
// list rules out are answered separately. So every name on the list is still covered, and every
// command the hub has is either on the list or one of those five additions.
const ADDED = ['allow', 'swarm', 'grill-me', 'automation', 'skill'];
assert.equal(M.COMMANDS.length, 60, '60 commands in scope');
const covered = [...M.COMMAND_NAMES, ...Object.keys(M.OUT_OF_SCOPE)];
assert.deepEqual(PAGE_ORDER.filter((p) => !covered.includes(p)), [], 'every command on the list is covered');
assert.deepEqual(M.COMMAND_NAMES.filter((n) => !PAGE_ORDER.includes(n)).sort(), ADDED.slice().sort(), 'the only commands beyond the list are the five that were built on top of it');
assert.equal(new Set(M.COMMAND_NAMES).size, 60, 'no duplicate command names');
assert.deepEqual(Object.keys(M.OUT_OF_SCOPE).filter((n) => M.COMMAND_NAMES.includes(n)), [], 'nothing is both built and declared out of scope');
for (const c of M.COMMANDS) { assert.ok(c.group && c.summary, c.name + ' needs a group and a summary'); }
ok('60 commands in scope, the 5 the list rules out answered separately, every list command covered');

// ---- parsing ----
assert.deepEqual(M.parseCommand('/model groq:openai/gpt-oss-120b'), { name: 'model', arg: 'groq:openai/gpt-oss-120b', raw: '/model groq:openai/gpt-oss-120b' });
assert.equal(M.parseCommand('/stop').arg, '');
assert.equal(M.parseCommand('hello'), null);
assert.equal(M.parseCommand('/'), null);
ok('a slash line parses into a name and an argument, ordinary text is not a command');

const mkSess = () => ({ key: 'admin', role: 'admin', root, messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'pehla' }, { role: 'assistant', content: 'jawab' }, { role: 'user', content: 'doosra' }, { role: 'assistant', content: 'jawab2' }] });
let sess = mkSess();
const ctx = (over = {}) => ({
  session: sess, key: 'admin', chatId: 424242, role: 'admin', root,
  send() {}, resetSession(s) { s.messages = [s.messages[0]]; },
  jobs: () => [{ id: 7, task: 'nightly check', status: 'running', step: 3 }],
  chatFn: async (msgs) => {
    const sys = String(msgs[0]?.content || '');
    let content = 'stub answer';
    if (/implementation plans/i.test(sys)) content = '# Goal\nShip the thing.\n\n1. Read the repo\n2. Change the one file\n3. Run the suite\n\nWhat could go wrong: a stale cache.\nHow to check: the suite passes.';
    else if (/reusable skill/i.test(sys)) content = '## Steps\n1. Open the repo and read package.json.\n2. Run the suite with node test/*.test.mjs.\n3. Deploy only if every suite passes.\n\n## Pitfalls\n- a stale node_modules hides a broken import';
    else if (/project rules/i.test(sys)) content = '## What this is\nA test project for the menu commands.\n\n## Run\nnode test/commands.test.mjs\n\n## Never\n- commit secrets\n- push to main';
    else if (/compress chat history/i.test(sys)) content = 'He asked for the menu commands; the session state, the queue and the goal were discussed; nothing is still open.';
    else if (/long-term memory/i.test(sys)) content = 'likes chai in the morning\nprefers short answers';
    else if (/at most 3 automations/i.test(sys)) content = 'Set a daily 9am brief with the weather and job status.\nSet an evening inbox digest at 8pm.\nWatch the deploy page every 6 hours.';
    else if (/merge two answers/i.test(sys)) content = 'Both answers agree: use the free runner. A said push first, B said test first, so test first then push.';
    return { message: { content }, provider: 'stub' };
  },
  ...over,
});
const run = (line, over) => M.runCommand(line, ctx(over));

// ---- unknown and out of scope ----
assert.match(await run('/nonsense'), /koi command nahi/);
assert.match(await run('/restart'), /out of scope/);
assert.match(await run('/login'), /out of scope/);
ok('an unknown command is named back, and the five out-of-scope ones say what Arow does instead');

// ---- owner-only ----
const userRun = (line) => M.runCommand(line, ctx({ role: 'user' }));
assert.match(await userRun('/yolo on'), /sirf owner/);
assert.match(await userRun('/help'), /Arow ke 60 command/, 'a normal user still gets help');
ok('a dangerous toggle is refused for a non-owner while help still works');

// ---- help ----
const help = await run('/help');
for (const name of M.COMMAND_NAMES) assert.ok(help.includes('/' + name), 'help must list /' + name);
assert.match(await run('/help model'), /\/model —/);
ok('help lists every command and explains one on request');

// ---- session commands ----
assert.match(await run('/new'), /Naya session/);
assert.equal(sess.messages.length, 1, 'a new session keeps only the system message');
sess = mkSess();
assert.match(await run('/title work'), /work/);
assert.match(await run('/resume work'), /Reopened "work"/);
assert.ok(sess.messages.length > 1, 'resume brings the saved turns back');
assert.match(await run('/undo 1'), /messages hata diye/);
assert.equal(sess.messages.filter((m) => m.role === 'user').length, 1, 'undo drops a whole turn');
ok('/new clears the history, /title saves it, /resume reopens it and /undo steps back one turn');

assert.match(await run('/queue check the price'), /Line me/);
assert.match(await run('/queue'), /check the price/);
assert.match(await run('/queue --clear'), /clear/);
assert.equal(C.dequeue('admin'), '', 'the queue is empty again');
assert.match(await run('/steer use the small file'), /Note daal diya/);
assert.equal(C.takeSteer('admin'), 'use the small file');
ok('/queue lines a prompt up and /steer leaves a note the loop then picks up');

assert.match(await run('/goal ship the menu'), /Goal set/);
assert.equal(C.goalFor('admin'), 'ship the menu');
assert.match(await run('/goal clear'), /hata diya/);
assert.match(await run('/status'), /Session: .*\(admin\)/);
assert.match(await run('/context'), /Messages:/);
assert.match(await run('/agents'), /nightly check/);
assert.match(await run('/whoami'), /admin/);
assert.match(await run('/profile'), /Work dir:/);
ok('goal, status, context, agents, whoami and profile report the real session and job state');

// ---- settings that the loop reads ----
const toggles = [['/fast on', 'fast', true], ['/voice on', 'voice', true], ['/mute on', 'mute', true], ['/footer off', 'footer', false], ['/yolo on', 'yolo', true], ['/approvals deny', 'approvals', 'deny'], ['/busy steer', 'busy', 'steer'], ['/personality short', 'personality', 'short']];
for (const [line, key, want] of toggles) { await run(line); assert.equal(C.get(key), want, line + ' must set ' + key); }
assert.match(await run('/reasoning high'), /reasoning high/);
assert.equal(C.sess('admin').reasoning, 'high');
assert.match(await run('/sethome'), /Home channel set/);
assert.match(await run('/reasoning nonsense'), /off, low, medium, high/);
ok('every toggle changes the stored setting the agent loop reads, and a bad value is refused');

// ---- approval gate ----
const held = C.hold('admin', 'echo approved-ok');
assert.match(await run('/approve'), new RegExp('#' + held.id));
const approved = await run('/approve ' + held.id);
assert.match(approved, /chal gaya/);
assert.match(approved, /approved-ok/, 'the approved command really ran');
const held2 = C.hold('admin', 'echo never-runs');
assert.match(await run('/deny ' + held2.id), /Mana kar diya/);
assert.equal(C.heldList().length, 0, 'a denied command leaves nothing behind');
ok('/approve runs a held command for real and /deny throws one away');

// ---- pause ----
assert.match(await run('/pause'), /Pause on/);
assert.match(await run('/plan something'), /Pause on hai/);
assert.match(await run('/status'), /Paused: yes/, 'status still answers while paused');
assert.match(await run('/pause off'), /Pause hataya/);
ok('/pause stops new work, still lets status through, and /pause off resumes');

// ---- memory ----
mem.add(sess, 'memory', 'chai pasand hai');
assert.match(await run('/memory'), /chai pasand hai/);
assert.match(await run('/memory delete chai'), /Hata diya/);
ok('/memory shows what is saved and can delete a line');

// ---- files: checkpoints and diff ----
fs.writeFileSync(path.join(root, 'notes.txt'), 'version one');
const cp = C.checkpoint(root, 'test');
assert.ok(cp.id, 'checkpoint made: ' + JSON.stringify(cp));
fs.writeFileSync(path.join(root, 'notes.txt'), 'version two');
assert.match(await run('/rollback'), new RegExp('#' + cp.id));
assert.match(await run('/rollback ' + cp.id), /wapas/);
assert.equal(fs.readFileSync(path.join(root, 'notes.txt'), 'utf8'), 'version one', 'rollback restores the file');
assert.match(await run('/diff'), /git repo nahi hai/);
ok('/rollback restores the work dir from a checkpoint and /diff says plainly there is no repo');

// ---- schedules ----
const before = sched.listSchedules().length;
assert.match(await run('/blueprint brief'), /Daily brief set/);
assert.equal(sched.listSchedules().length, before + 1, 'a blueprint creates a real schedule');
assert.match(await run('/loop every 2h check the market'), /Loop #/);
assert.equal(sched.listSchedules().length, before + 2);
assert.match(await run('/agents'), /Schedules:/);
ok('/blueprint and /loop create real schedules that /agents then lists');

// ---- the rest answer with something real, not a stub line ----
for (const line of ['/bundles', '/kanban', '/curator', '/reload', '/suggestions clear', '/platforms', '/model']) {
  const out = await run(line);
  assert.ok(typeof out === 'string' && out.length > 3, line + ' answered: ' + out);
}
ok('bundles, kanban, curator, reload, suggestions, platforms and model all answer from real state');

// ---- the wiring: a setting reaches the model in the next turn ----
const bodies = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/chat/completions')) {
    bodies.push(JSON.parse(opts.body || '{}'));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'theek hai bhai' } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return new Response(JSON.stringify({ data: [{ id: 'cmdp-flagship' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const reg = await import('../providers.js');
const router = await import('../router.js');
globalThis.__HUBKEYS.cmdp = 'k-cmdp';
reg.registerProvider({ id: 'cmdp', name: 'Menu Test Provider', base: 'https://api.cmdp.test/v1', key: () => globalThis.__HUBKEYS.cmdp, aliases: ['cm'], caps: { tools: true, vision: false }, prefer: [/^cmdp-flagship/] });
router.ROLE_SLOTS.chat.unshift(['cmdp', null]);

const agent = await import('../agent.js');
const live = agent.sessionFor('admin', { role: 'admin', root });
await live.ready;
await run('/goal ship the menu');
await run('/personality short');
await run('/reasoning high');
await run('/fast on');
await run('/model cmdp:cmdp-flagship');
const turn = await agent.converse(live, 'namaste');
assert.match(String(turn.reply), /theek hai/);
const first = bodies[0];
const sys = String(first.messages[0].content);
assert.match(sys, /ship the menu/, 'the goal must be in the system prompt');
assert.match(sys, /as few words as possible/, 'the personality must be in the system prompt');
assert.match(sys, /Thinking depth: high/, 'the reasoning depth must be in the system prompt');
assert.match(sys, /Fast mode is on/, 'fast mode must be in the system prompt');
assert.equal(first.model, 'cmdp-flagship', 'the session model must be the one the provider is asked for');
ok('goal, personality, reasoning, fast mode and the model all reach the real model request');

await run('/steer use the smaller file');
await agent.converse(live, 'aur batao');
const second = bodies[bodies.length - 1];
assert.ok(JSON.stringify(second.messages).includes('use the smaller file'), 'a steer note must reach the model mid-turn');
ok('a /steer note is injected into the running turn and reaches the model');


// ---- every remaining command is invoked, so none of them is an untested stub ----
const stopped = [];
const stubCtx = () => ctx({ stop: () => { stopped.push(1); return true; }, discardStuck: () => stopped.push('discard'), runTurn: (t) => stopped.push(t), sessionFor: () => ({ messages: [] }) });
assert.match(await M.runCommand('/stop', stubCtx()), /Rok diya/);
assert.match(await M.runCommand('/discard', stubCtx()), /Session saaf/);
assert.match(await M.runCommand('/save handoff', stubCtx()), /Saved as "handoff"/);
assert.match(await M.runCommand('/retry', stubCtx()), /dobara bhej diya/);
assert.match(await M.runCommand('/branch side-check', stubCtx()), /Branch "side-check"/);
assert.match(await M.runCommand('/topic deploy', stubCtx()), /topic/i);
assert.match(await M.runCommand('/topic off', stubCtx()), /Topic band/);
assert.match(await M.runCommand('/autoprune on', stubCtx()), /autoprune on/);
assert.equal(await M.runCommand('/start', stubCtx()), null, '/start says nothing');
assert.match(await M.runCommand('/bg check the queue', stubCtx()), /background jobs is process me available nahi/);
const bgRun = M.runCommand('/bg nightly sweep', ctx({ startBg: () => ({ id: 12 }) }));
assert.match(await bgRun, /Background job #12/);
assert.match(await M.runCommand('/curator --prune', stubCtx()), /Skills:/);
assert.match(await M.runCommand('/suggestions', stubCtx()), /suggestion|automation/i);
assert.match(await M.runCommand('/rollback 999999', stubCtx()), /no checkpoint/);
assert.match(await M.runCommand('/resume nosuch', stubCtx()), /no saved session/);
assert.match(await M.runCommand('/model nonsense', stubCtx()), /provider:model/);
ok('stop, discard, save, retry, branch, topic, autoprune, start, bg, curator --prune, suggestions, rollback and resume all behave');

// the commands that need a model call: each one runs the handler and uses the answer
for (const line of ['/btw kya haal hai', '/plan deploy the site', '/moa best free host', '/compress 2', '/refine', '/review the last change', '/learn deploy-check | what to check before a deploy', '/init demo']) {
  const out = await M.runCommand(line, stubCtx());
  assert.ok(typeof out === 'string' && out.length > 3, line + ' answered: ' + out);
}
ok('btw, plan, moa, compress, refine, review, learn and init all run and answer');


// ---- a bad model reply must not become a file, a skill or a memory fact ----
const bad = (text) => ctx({ chatFn: async () => ({ message: { content: text }, provider: 'stub' }) });
const skillsMod = await import('../skills.js');
const beforeSkills = skillsMod.listSkills().length;
assert.match(await M.runCommand('/learn refusal-check | something', bad('I cannot do that.')), /Skill nahi likhi: the model refused/);
assert.equal(skillsMod.listSkills().length, beforeSkills, 'a refusal must not create a skill');
assert.match(await M.runCommand('/learn short-check | something', bad('# x')), /too short/);
assert.equal(skillsMod.listSkills().length, beforeSkills, 'a stub must not create a skill');
const plansBefore = fs.readdirSync(root).filter((f) => /^plan-/.test(f)).length;
assert.match(await M.runCommand('/plan tiny', bad('ok')), /Plan nahi bana: the plan was too short/);
assert.equal(fs.readdirSync(root).filter((f) => /^plan-/.test(f)).length, plansBefore, 'a refused plan writes no file');
assert.match(await M.runCommand('/init secretproj', bad('## What this is\nA test project with a long enough description to pass the length check.\n\n## Run\nnode test.mjs\n\napi_key: sk-abcdefghijklmnopqrstuvwxyz\n\n## Never\n- commit secrets')), /looks like a secret/);
assert.equal(fs.existsSync(path.join(process.env.HUB_DATA, 'rules', 'secretproj.md')), false, 'a secret never reaches the rules file');
const bigSess = { key: 'admin', role: 'admin', root, messages: [{ role: 'system', content: 'sys' }, ...Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'message ' + i + ' with a few words in it' }))] };
const badBig = (text) => ctx({ session: bigSess, chatFn: async () => ({ message: { content: text }, provider: 'stub' }) });
assert.match(await M.runCommand('/compress 1', badBig('')), /Compress nahi hua: the model returned nothing/);
assert.equal(bigSess.messages.length, 13, 'a refused compress leaves the context untouched');
assert.match(await M.runCommand('/btw kuch', bad('')), /khali jawab/);
assert.match(await M.runCommand('/review kuch', ctx({ runAgent: async () => ({ summary: '' }) })), /khali jawab/);
ok('a refusal, a stub, a secret or an empty reply never becomes a skill, a plan, a rules file or a memory fact');

// ---- a good reply does become the artifact, and an existing skill is not clobbered ----
assert.match(await M.runCommand('/learn release-check | what to check before a release', ctx()), /Skill "release-check" ban gayi/);
assert.ok(skillsMod.listSkills().some((x) => x.name === 'release-check'), 'the skill exists on disk');
assert.match(await M.runCommand('/learn release-check | again', ctx()), /pehle se hai/);
assert.match(await M.runCommand('/init demo', ctx()), /project rules for "demo"/);
const rulesFile = path.join(process.env.HUB_DATA, 'rules', 'demo.md');
assert.ok(fs.existsSync(rulesFile), 'the rules file was written');
fs.writeFileSync(rulesFile, 'his own hand-written rules');
assert.match(await M.runCommand('/init demo', ctx()), /Purani rules/);
assert.ok(fs.readdirSync(path.join(process.env.HUB_DATA, 'rules')).some((f) => f.startsWith('demo.md.') && f.endsWith('.bak')), 'the old rules were kept beside the new file');
ok('a good reply writes the skill and the rules file, an existing skill is not clobbered, and old rules are kept as a .bak');

await run('/fast off');
await run('/goal clear');
console.log('commands: ' + n + ' checks passed');
