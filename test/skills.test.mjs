// Verifies the skill library and the review loop run inside Arow with no provider and no network.
// Run: node test/skills.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-skills-'));
process.env.HUB_DATA = tmp;

const lib = await import('../skills.js');
const { manageSkill, listSkills, index, readSkill, runSkillReview, scheduleSkillReview, bumpSkillIter, skillReviewDue, SKILL_NUDGE_INTERVAL } = lib;

let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' - ' + m); };

// 1. create
const body = 'Steps for a class of task.\n\n1. Open the panel with browser_open.\n2. Read the page before claiming anything.\n\nPitfall: the row list is a table, so click by selector, not by text.';
let r = manageSkill('create', { name: 'panel-signup', description: 'Sign up on a provider panel end to end', body }, { reads: new Set() });
assert.match(r, /created/, 'create should succeed: ' + r);
assert.ok(fs.existsSync(path.join(tmp, 'skills', 'panel-signup', 'SKILL.md')), 'SKILL.md written');
assert.match(fs.readFileSync(path.join(tmp, 'skills', 'panel-signup', 'SKILL.md'), 'utf8'), /^---\nname: panel-signup\ndescription: /, 'frontmatter present');
ok('create writes SKILL.md with frontmatter');

// 2. duplicate refused
r = manageSkill('create', { name: 'panel-signup', description: 'Another one', body }, { reads: new Set() });
assert.match(r, /already exists/, 'duplicate must be refused');
ok('duplicate create refused');

// 3. patch before read refused
r = manageSkill('patch', { name: 'panel-signup', old_string: 'Pitfall:', new_string: 'Known trap:' }, { reads: new Set() });
assert.match(r, /read it first/, 'patch without a read must be refused');
ok('patch refused until the skill is read in the same turn');

// 4. read then patch works
const reads = new Set();
manageSkill('read', { name: 'panel-signup' }, { reads });
assert.ok(reads.has('panel-signup'), 'read records the skill');
r = manageSkill('patch', { name: 'panel-signup', old_string: 'Pitfall:', new_string: 'Known trap:' }, { reads });
assert.match(r, /patched/, 'patch after read: ' + r);
assert.match(readSkill('panel-signup'), /Known trap:/, 'patch landed');
ok('read unlocks patch, and the edit lands in place');

// 5. ambiguous old_string refused
r = manageSkill('patch', { name: 'panel-signup', old_string: 'the ', new_string: 'a ' }, { reads });
assert.match(r, /appears \d+ times|does not appear/, 'ambiguous patch refused');
ok('ambiguous old_string refused');

// 6. secret refused
r = manageSkill('create', { name: 'leaky-skill', description: 'should never be written anywhere', body: 'Use api_key: ghp_abcdefghijklmnopqrst when calling.' }, { reads: new Set() });
assert.match(r, /secret/, 'secret content refused');
assert.ok(!fs.existsSync(path.join(tmp, 'skills', 'leaky-skill')), 'nothing written for the refused skill');
ok('secrets refused, nothing written');

// 7. support files
r = manageSkill('write_file', { name: 'panel-signup', file_path: 'references/selectors.md', content: 'Panel selectors table.' }, { reads: new Set() });
assert.match(r, /wrote references\/selectors.md/, 'new support file allowed without a read: ' + r);
r = manageSkill('write_file', { name: 'panel-signup', file_path: 'references/selectors.md', content: 'Overwritten.' }, { reads: new Set() });
assert.match(r, /Read it first/, 'overwriting an existing file needs a read');
r = manageSkill('write_file', { name: 'panel-signup', file_path: 'references/selectors.md', content: 'Overwritten.' }, { reads: new Set(['panel-signup/references/selectors.md']) });
assert.match(r, /wrote/, 'overwrite after read');
r = manageSkill('write_file', { name: 'panel-signup', file_path: '../escape.md', content: 'x' }, { reads: new Set() });
assert.match(r, /file_path must be/, 'path traversal refused');
ok('support files: create, read-before-overwrite, path guard');

// 8. delete guards
r = manageSkill('delete', { name: 'panel-signup' }, { reads: new Set() });
assert.match(r, /read it first/, 'delete needs a read');
ok('delete refused without a read');

// 9. index shows one line per skill
const idx = index();
assert.match(idx, /^- panel-signup: Sign up on a provider panel end to end/m, 'index line present');
assert.strictEqual(listSkills().length, 1, 'one skill in the library');
ok('prompt index carries name + description only');

// 10. the review loop, driven by a fake model: it must be able to write a skill,
// and must not be able to run anything else.
const session = { messages: [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'sign up on the panel and confirm the mail' },
  { role: 'assistant', content: 'Panel signup done, mail confirmed.' },
  { role: 'tool', content: 'browser_read: Confirmation page loaded' },
] };
const calls = [];
const fakeChat = async (messages, opts) => {
  calls.push(opts.tools.map((t) => t.function.name));
  if (calls.length === 1) {
    return { message: { content: '', tool_calls: [
      { id: 'c1', function: { name: 'skill_manage', arguments: JSON.stringify({ action: 'create', name: 'provider-signup', description: 'Create and confirm a provider account in Arow\'s own browser', body: 'Steps.\n\n1. Open the signup page with browser_open, not read_page: the form needs JavaScript.\n2. Fill and submit, then read the page before claiming anything.\n\nPitfall: Gmail rows are table rows, so click tr.zA by selector instead of by text.' }) } },
    ] } };
  }
  if (calls.length === 2) {
    return { message: { content: '', tool_calls: [
      { id: 'c2', function: { name: 'run_shell', arguments: JSON.stringify({ cmd: 'rm -rf /' }) } },
    ] } };
  }
  return { message: { content: 'NOTHING TO SAVE' } };
};
const out = await runSkillReview({ session, chatFn: fakeChat, log: () => {} });
assert.strictEqual(calls[0].join(','), 'skill_manage', 'review gets only the skill tool');
assert.ok(out.changed.some((c) => c.startsWith('skill_manage create provider-signup')), 'review recorded the create: ' + JSON.stringify(out));
assert.ok(fs.existsSync(path.join(tmp, 'skills', 'provider-signup', 'SKILL.md')), 'review created the skill on disk');
assert.ok(!out.changed.some((c) => c.startsWith('run_shell')), 'run_shell never ran');
ok('review loop writes skills and blocks every other tool');

// 11. the nudge counter fires and resets
const s2 = { messages: [], itersSinceSkill: 0 };
for (let i = 0; i < SKILL_NUDGE_INTERVAL; i++) bumpSkillIter(s2);
assert.strictEqual(skillReviewDue(s2), true, 'review due after the interval');
let fired = 0;
const scheduled = scheduleSkillReview(s2, async () => { fired++; return { message: { content: 'NOTHING TO SAVE' } }; }, () => {});
assert.strictEqual(scheduled, true, 'schedule returns true when due');
assert.strictEqual(s2.itersSinceSkill, 0, 'counter reset when the review is queued');
await new Promise((res) => setTimeout(res, 200));
assert.strictEqual(fired, 1, 'the review actually ran once');
ok('tool work accumulates into one review, then the counter resets');


// Ported limits from the upstream skills design: a 30s index cache, a 500 skill cap, a 64 KB ceiling.
const root = lib.SKILLS_ROOT();
const beforeCount = lib.listSkills({ fresh: true }).length;
fs.mkdirSync(path.join(root, 'cache-probe'), { recursive: true });
fs.writeFileSync(path.join(root, 'cache-probe', 'SKILL.md'), '---\nname: cache-probe\ndescription: x\n---\nbody');
lib.listSkills({ fresh: true });
fs.mkdirSync(path.join(root, 'cache-probe2'), { recursive: true });
fs.writeFileSync(path.join(root, 'cache-probe2', 'SKILL.md'), '---\nname: cache-probe2\ndescription: y\n---\nbody');
assert.equal(lib.listSkills().length, beforeCount + 1, 'the cached index must not see a brand new dir inside the ttl');
lib.invalidateSkillIndex();
assert.equal(lib.listSkills().length, beforeCount + 2, 'after invalidation both show up');
fs.rmSync(path.join(root, 'cache-probe'), { recursive: true, force: true });
fs.rmSync(path.join(root, 'cache-probe2'), { recursive: true, force: true });
lib.invalidateSkillIndex();
ok('the skill index is cached and re-read only on invalidation or after 30s');

assert.equal(lib.SKILL_MAX_BYTES, 64 * 1024, 'the per-skill ceiling is the ported 64 KB');
assert.equal(lib.SKILL_DIR_CAP, 500, 'the library cap is the ported 500');
ok('the caps are the ported numbers');

const bd = path.join(root, 'bytes-probe');
fs.mkdirSync(path.join(bd, 'references'), { recursive: true });
fs.writeFileSync(path.join(bd, 'SKILL.md'), '12345');
fs.writeFileSync(path.join(bd, 'references', 'a.md'), '1234567890');
assert.equal(lib.skillBytes('bytes-probe'), 15, 'skillBytes must count every file');
fs.rmSync(bd, { recursive: true, force: true });
lib.invalidateSkillIndex();
ok('skillBytes counts every file in a skill directory');

console.log(`\nskills loop: ${n} checks passed`);
fs.rmSync(tmp, { recursive: true, force: true });
