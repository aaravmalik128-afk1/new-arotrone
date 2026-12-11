// Tool arguments: repair against the schema, and name what is still wrong.
// Run: node test/args.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-args-data-'));
process.env.HUB_WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-args-work-'));
globalThis.__HUBKEYS = {};

const args = await import('../args.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);

// a couple of real tool specs to validate against
const specs = [
  { type: 'function', function: { name: 'patch', parameters: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_string', 'new_string'] } } },
  { type: 'function', function: { name: 'set_timer', parameters: { type: 'object', properties: { seconds: { type: 'integer' }, note: { type: 'string' } }, required: ['seconds'] } } },
  { type: 'function', function: { name: 'list_dir', parameters: { type: 'object', properties: { path: { type: 'string' } } } } },
];
assert.strictEqual(args.setToolSpecs(specs), 3);
ok('the dispatcher hands its own tool schemas to the argument layer');

// ---- parsing what models actually emit ----
let p = args.parseArgs('{"path":"a.txt"}');
assert.deepStrictEqual(p.value, { path: 'a.txt' });
assert.ok(!p.repaired);
p = args.parseArgs('```json\n{"path":"a.txt"}\n```');
assert.deepStrictEqual(p.value, { path: 'a.txt' });
assert.ok(p.repaired, 'a code fence is stripped');
p = args.parseArgs("{'path':'a.txt',}");
assert.deepStrictEqual(p.value, { path: 'a.txt' });
assert.ok(p.repaired, 'single quotes and a trailing comma are repaired');
assert.strictEqual(args.parseArgs('').value && Object.keys(args.parseArgs('').value).length, 0);
assert.strictEqual(args.parseArgs('not json at all').ok, false);
ok('a code fence, single quotes and a trailing comma are repaired; junk is reported, not guessed at');

// ---- coercion ----
let r = args.prepareArgs('set_timer', '{"seconds":"90"}');
assert.strictEqual(r.error, undefined, r.error);
assert.strictEqual(r.args.seconds, 90);
assert.match(r.notes.join(' '), /string -> number/);
ok('a number sent as a string becomes a number');

r = args.prepareArgs('patch', '{"path":"a.txt","old_string":"x","new_string":"y","replace_all":"true"}');
assert.strictEqual(r.args.replace_all, true);
ok('a boolean sent as "true" becomes true');

r = args.prepareArgs('patch', '{"path":"a.txt","old_string":"x","new_string":42}');
assert.strictEqual(r.args.new_string, '42');
ok('a number sent where text was expected becomes text');

// ---- refusals that name the problem ----
r = args.prepareArgs('patch', '{"file":"a.txt","old_string":"x","new_string":"y"}');
assert.match(r.error, /unknown argument "file" for patch/);
assert.match(r.error, /It accepts: path, old_string, new_string, replace_all/);
ok('a wrong argument name is refused and the real ones are listed');

r = args.prepareArgs('patch', '{"path":"a.txt","old_string":"x"}');
assert.match(r.error, /patch needs "new_string"/);
ok('a missing required argument is named');

r = args.prepareArgs('set_timer', '{"seconds":"ninety"}');
assert.match(r.error, /argument "seconds" for set_timer: expected a number/);
ok('a value that cannot be coerced is refused with the argument and the type');

r = args.prepareArgs('set_timer', '{"seconds":2.5}');
assert.match(r.error, /expected a whole number/);
ok('a fraction where a whole number is required is refused instead of truncated');

// ---- untouched when already right ----
const good = { path: 'a.txt', old_string: 'x', new_string: 'y' };
r = args.prepareArgs('patch', JSON.stringify(good));
assert.deepStrictEqual(r.args, good);
assert.strictEqual(r.error, undefined);
assert.deepStrictEqual(r.notes, []);
ok('arguments that are already correct come through untouched');

// an unknown tool is left alone: the dispatcher reports that, not this layer
r = args.prepareArgs('no_such_tool', '{"a":1}');
assert.deepStrictEqual(r.args, { a: 1 });
assert.strictEqual(r.error, undefined);
ok('an unknown tool passes through so the dispatcher can say the tool does not exist');

// ---- the visible surface ----
const list = args.argsTool({});
assert.match(list, /patch/);
assert.match(list, /set_timer/);
const help = args.argsTool({ tool: 'patch' });
assert.match(help, /- path \(string, required\)/);
assert.match(help, /- replace_all \(boolean\)/);
assert.match(args.argsTool({ tool: 'nope' }), /error: no tool named nope/);
ok('tool_help lists the tools, and shows one tool\'s arguments with types and what is required');

console.log('\nargs: ' + n + ' checks passed');
