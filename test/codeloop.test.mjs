// The code loop and git tools, proven on a real temp repo: run a failing test, read the failure, fix it,
// run again, then git status/diff/commit/branch. Also the push guard.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { codeRun, codeEvents, gitTool, codeTool, CODENAMES } from '../codeloop.js';
import { CORE } from '../deferral.js';

let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'code-'));
const sh = (c) => execFileSync('bash', ['-lc', c], { cwd: root, encoding: 'utf8' });

// a real repo with a real failing test
fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
fs.writeFileSync(path.join(root, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a - b;\n');
fs.writeFileSync(path.join(root, 'sum.test.mjs'), "import assert from 'node:assert/strict';\nimport { sum } from './lib/sum.mjs';\nassert.equal(sum(2, 3), 5);\nconsole.log('sum ok');\n");
sh('git init -q && git config user.email a@b.c && git config user.name a');

const fail = await codeRun({ cmd: 'node sum.test.mjs', task: 'fix-sum' }, { root });
assert.match(fail, /^failed with exit 1/); ok('the first run is recorded as a real failure');
assert.match(fail, /AssertionError|expected/); ok('the failure output is handed back, not swallowed');

// fix it, the way a code loop does
fs.writeFileSync(path.join(root, 'lib', 'sum.mjs'), 'export const sum = (a, b) => a + b;\n');
const pass = await codeRun({ cmd: 'node sum.test.mjs', task: 'fix-sum' }, { root });
assert.match(pass, /^passed in /); assert.match(pass, /sum ok/); ok('the fixed run passes and says so');

const evs = codeEvents({ task: 'fix-sum' }, { root });
assert.match(evs, /2 event\(s\)/); assert.match(evs, /run "node sum.test.mjs" -> ok/); ok('both runs are in the task event stream, so a resume can read what happened');
assert.match(codeEvents({ task: 'nothing-here' }, { root }), /no events recorded yet/); ok('an empty task says so');

// git, as first-class tools
assert.match(await gitTool({ action: 'status' }, { root }), /\?\? lib\//); ok('git status lists the untracked work');
await gitTool({ action: 'add', path: '.' }, { root });
const st2 = await gitTool({ action: 'status' }, { root });
assert.match(st2, /^A  lib\/sum\.mjs|^A  sum\.test\.mjs/m); ok('git add stages the files');
const diff = await gitTool({ action: 'diff', staged: true }, { root });
assert.match(diff, /a \+ b/); ok('git diff shows the staged change');
const bad = await gitTool({ action: 'commit', message: 'x' }, { root });
assert.match(bad, /^error: that message is too short/); ok('a useless commit message is refused');
const com = await gitTool({ action: 'commit', message: 'fix sum to add instead of subtract' }, { root });
assert.match(com, /^committed/); ok('git commit commits');
assert.match(await gitTool({ action: 'log' }, { root }), /fix sum to add/); ok('git log shows the commit');

// branch and the push guard
const br = await gitTool({ action: 'branch', name: 'fix/sum' }, { root });
assert.match(br, /fix\/sum|Switched/); ok('git branch creates and switches');
assert.match(await gitTool({ action: 'branch' }, { root }), /fix\/sum/); ok('the current branch is reported');
const pushed = await gitTool({ action: 'push' }, { root });
assert.match(pushed, /^error: no push route is configured here/); ok('push with no route refuses instead of pretending');
const guarded = await gitTool({ action: 'push' }, { root: root, pushAllowed: async () => false });
assert.match(guarded, /no push route/); ok('the push guard is honoured');

// main is never pushed from a tool
sh('git checkout -q -B main');
const onMain = await gitTool({ action: 'push' }, { root, pushAllowed: async () => true });
assert.match(onMain, /^error: refusing to push main/); ok('a tool never pushes main');

// the tool surface
for (const t of ['code_run', 'code_events', 'git_status', 'git_diff', 'git_commit', 'git_branch', 'git_log', 'git_add', 'git_push']) assert.ok(CODENAMES.has(t), t);
ok('all nine code and git tools are registered');
assert.match(await codeTool('git_status', {}, { root }), /main|fix/); ok('the dispatcher routes git_status');
for (const t of ['weather', 'currency', 'pincode', 'wiki', 'ifsc', 'dictionary', 'news', 'code_run', 'git_status', 'git_commit']) assert.ok(CORE.has(t), t);
ok('the answer tools and the code loop are in the always-visible core list');

console.log('\ncode loop: ' + n + ' checks passed');
