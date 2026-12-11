// Tool deferral: a core list in every request, the rest behind tool_search.
// Run: node test/deferral.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-defer-data-'));
process.env.HUB_WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-defer-work-'));
globalThis.__HUBKEYS = {};
delete process.env.HUB_DEFER_TOOLS;

const d = await import('../deferral.js');
const agent = await import('../agent.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);
const all = agent.TOOLS;

// ---- the split ----
assert.ok(all.length >= 90, 'tool list: ' + all.length);
const active = d.activeTools(all, {});
const names = active.map((t) => t.function.name);
assert.ok(names.includes('read_file') && names.includes('patch') && names.includes('run_shell'));
assert.ok(names.includes('tool_search'), 'tool_search itself is always visible');
assert.ok(!names.includes('mailtm_create'), 'a rarely used tool is not sent');
assert.ok(active.length < all.length, 'the request is smaller than the full list: ' + active.length + '/' + all.length);
ok('a request carries the core tools only (' + active.length + ' of ' + all.length + '), and tool_search is always one of them');

const deferred = d.deferredTools(all, {});
assert.ok(deferred.length > 0);
assert.ok(!deferred.some((t) => d.CORE.has(t.function.name)));
ok('the deferred set is exactly the tools that are not core (' + deferred.length + ')');

// ---- search unlocks a tool for the next request ----
const session = {};
let out = d.toolSearch({ query: 'temp mail inbox' }, session, all);
assert.match(out, /mailtm/, 'the mail tools were found: ' + out);
assert.ok(session.toolsUnlocked.size >= 1);
const after = d.activeTools(all, session).map((t) => t.function.name);
assert.ok(after.some((x) => x.startsWith('mailtm')), 'the unlocked tool is now in the request');
assert.ok(after.length > names.length);
ok('tool_search by what you want to do adds the matching tool to the next request');

// naming a tool directly works too
const s2 = {};
out = d.toolSearch({ query: 'style_video' }, s2, all);
assert.match(out, /style_video/);
assert.ok(s2.toolsUnlocked.has('style_video'));
ok('naming a tool directly adds that tool');

// a miss is honest and still useful
const s3 = {};
out = d.toolSearch({ query: 'fly me to the moon' }, s3, all);
assert.match(out, /no tool matched/);
assert.match(out, /add_tool/, 'it points at the escape hatch');
assert.strictEqual(s3.toolsUnlocked, undefined, 'a miss unlocks nothing');
ok('a query nothing matches says so, names some deferred tools and points at add_tool');

// no query lists what is available
out = d.toolSearch({}, {}, all);
assert.match(out, /deferred tools \(\d+\)/);
ok('an empty query lists the deferred tools instead of guessing');

// ---- the bound ----
const s4 = {};
for (let i = 0; i < 40; i++) d.toolSearch({ query: 'mail video audio extension session' }, s4, all);
assert.ok(s4.toolsUnlocked.size <= 30, 'unlocks are capped: ' + s4.toolsUnlocked.size);
ok('unlocks are bounded at 30 so the request cannot grow without limit');

// ---- the switch ----
process.env.HUB_DEFER_TOOLS = '0';
assert.strictEqual(d.activeTools(all, {}).length, all.length, 'deferral off sends everything');
process.env.HUB_DEFER_TOOLS = '1';
assert.ok(d.activeTools(all, {}).length < all.length);
ok('deferral can be switched off with HUB_DEFER_TOOLS=0, and is on by default');

console.log('\ndeferral: ' + n + ' checks passed');
