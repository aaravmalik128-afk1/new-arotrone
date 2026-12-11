// Subordinate agents: profiles, spawn, workspace, messages, and the rule that a parent's claim about its
// subordinate is checked against the subordinate's own record.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  spawnAgent, resultOf, say, inbox, saveProfile, loadProfile, listProfiles,
  setSpawnRunner, setIdMaker, subTool, checkSubordinateClaim, SUBNAMES,
} from '../subagents.js';

let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sub-'));
let counter = 0;
setIdMaker(() => 'sub-' + (++counter));

// profiles
const bad = saveProfile(root, { name: 'x', prompt: 'short' });
assert.match(bad.error, /at least 10 characters/); ok('a profile with a useless prompt is refused');
const good = saveProfile(root, { name: 'researcher', prompt: 'Read sources and report what they actually say, with links.', tools: ['web_search', 'read_page'] });
assert.equal(good.profile.name, 'researcher'); ok('a profile saves with its prompt and tool subset');
assert.equal(loadProfile(root, 'researcher').tools.length, 2); ok('the saved profile loads back with its tools');
assert.deepEqual(listProfiles(root), ['researcher']); ok('profiles are listed by name');
assert.equal(loadProfile(root, 'nope'), null); ok('an unknown profile is null, not a guess');

// spawn with no runner: queued, and it says so
const q = await spawnAgent({ goal: 'find three sources on x', profile: 'researcher' }, { root });
assert.match(q, /spawned sub-1/); assert.match(q, /queued, not started/); ok('with no runner attached a spawn is queued and says so');
const recDir = path.join(root, '.agents', 'sub-1');
assert.ok(fs.existsSync(path.join(recDir, 'work'))); ok('the subordinate gets its own workspace directory');
assert.equal(resultOf(root, 'sub-1').status, 'queued'); ok('a queued subordinate is not reported as finished');

// spawn with a runner: it actually runs and records a result
setSpawnRunner(async (rec) => {
  fs.writeFileSync(path.join(rec.work, 'notes.txt'), 'found three sources');
  return { summary: 'found three sources and wrote notes.txt', steps: 4 };
});
const r2 = await spawnAgent({ goal: 'find three sources on y', profile: 'researcher' }, { root });
assert.match(r2, /spawned sub-2/); assert.match(r2, /It is running/); ok('a spawn with a runner starts in the background');
for (let i = 0; i < 40 && resultOf(root, 'sub-2').status === 'running'; i++) await new Promise((r) => setTimeout(r, 25));
const done = resultOf(root, 'sub-2');
assert.equal(done.status, 'done'); assert.match(done.text, /found three sources and wrote notes.txt/); ok('the result comes back from the record, with its step count');
assert.ok(fs.existsSync(path.join(root, '.agents', 'sub-2', 'work', 'notes.txt'))); ok('the workspace keeps the file the subordinate wrote');

// the parent cannot claim a finished subordinate that did not finish
assert.deepEqual(checkSubordinateClaim(root, ['sub-2']), []); ok('a done subordinate passes the claim check');
assert.match(checkSubordinateClaim(root, ['sub-1'])[0], /queued, not done/); ok('a queued subordinate fails the claim check');
assert.match(checkSubordinateClaim(root, ['sub-99'])[0], /no such subordinate/); ok('an invented subordinate id fails the claim check');

// a failed subordinate is never a success
setSpawnRunner(async () => { throw new Error('provider blew up'); });
await spawnAgent({ goal: 'this one fails' }, { root });
for (let i = 0; i < 40 && resultOf(root, 'sub-3').status === 'running'; i++) await new Promise((r) => setTimeout(r, 25));
const failed = resultOf(root, 'sub-3');
assert.equal(failed.status, 'failed'); assert.match(failed.text, /provider blew up/); ok('a runner that throws is recorded as failed with the reason');
assert.match(checkSubordinateClaim(root, ['sub-3'])[0], /failed, not done/); ok('a failed subordinate fails the claim check');

// messages both ways
assert.match(await subTool('agent_say', { id: 'sub-2', message: 'focus on primary sources' }, { root }), /sent to sub-2/); ok('the parent can message a running subordinate');
say(root, 'sub-2', 'subordinate', 'half way there');
const ib = await subTool('agent_inbox', { id: 'sub-2' }, { root });
assert.match(ib, /parent: focus on primary sources/); assert.match(ib, /subordinate: half way there/); ok('both directions are in the inbox');
assert.match(await subTool('agent_report', { id: 'sub-2', message: 'two of three done' }, { root }), /reported to the parent/); ok('a subordinate can report progress to the parent');
assert.match(await subTool('agent_say', { id: 'ghost', message: 'x' }, { root }), /^error: no subordinate/); ok('messaging a subordinate that does not exist is refused');

// the tool surface
const list = await subTool('agent_list', {}, { root });
assert.match(list, /sub-2 \[done\]/); ok('agent_list shows every subordinate with its status');
assert.match(await subTool('agent_result', { id: 'sub-2' }, { root }), /finished/); ok('agent_result reads the record through the dispatcher');
for (const t of ['agent_spawn', 'agent_result', 'agent_say', 'agent_inbox', 'agent_report', 'profile_save', 'profile_list', 'profile_show', 'agent_list']) assert.ok(SUBNAMES.has(t), t);
ok('all nine subordinate tools are registered');

console.log('\nsubagents: ' + n + ' checks passed');
