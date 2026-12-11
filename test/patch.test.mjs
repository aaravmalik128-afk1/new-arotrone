// patch: span editing with fuzzy whitespace matching, one unique match, and read-before-write.
// Run: node test/patch.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-patch-'));
process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-patch-data-'));
process.env.HUB_WORK = root;
const ef = await import('../editfile.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);
const write = (name, text) => { const f = path.join(root, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

// ---- pure span matching ----
const base = 'const a = 1;\nconst b = 2;\nconst c = 3;\n';

ef.beginTurn();
let r = ef.applyPatch(base, 'const b = 2;', 'const b = 20;');
assert.strictEqual(r.ok, true);
assert.strictEqual(r.text, 'const a = 1;\nconst b = 20;\nconst c = 3;\n');
assert.strictEqual(r.mode, 'exact');
ok('an exact span is replaced and nothing else changes');

r = ef.applyPatch(base, '  const b = 2;  ', 'const b = 21;');
assert.strictEqual(r.ok, true);
assert.strictEqual(r.mode, 'fuzzy');
assert.strictEqual(r.text, 'const a = 1;\nconst b = 21;\nconst c = 3;\n', 'fuzzy match replaced the real line: ' + JSON.stringify(r.text));
ok('indentation and trailing-space drift still matches, and the file keeps its own indentation');

// multi-line fuzzy
const nested = 'function f() {\n    if (x) {\n        return 1;\n    }\n}\n';
r = ef.applyPatch(nested, 'if (x) {\nreturn 1;\n}', 'if (x) {\nreturn 2;\n}');
assert.strictEqual(r.ok, true);
assert.match(r.text, /return 2;/);
assert.match(r.text, /^ {4}if \(x\) \{$/m, 'the matched block kept its real indentation');
ok('a multi-line block matches with different indentation and is replaced in place');

// ambiguity is refused with a count
r = ef.applyPatch(base, 'const', 'let');
assert.strictEqual(r.ok, false);
assert.match(r.error, /matches 3 places \(lines 1, 2, 3\)/, r.error);
r = ef.applyPatch('a\na\na\n', 'a', 'b');
assert.match(r.error, /matches 3 places/, r.error);
ok('an ambiguous old_string is refused and the refusal says how many places matched');

// replace_all
r = ef.applyPatch('a\na\na\n', 'a', 'b', { replaceAll: true });
assert.strictEqual(r.ok, true);
assert.strictEqual(r.text, 'b\nb\nb\n');
assert.strictEqual(r.count, 3);
ok('replace_all changes every occurrence and reports the count');

// not found: names the closest lines instead of guessing
r = ef.applyPatch(base, 'const zzz = 9;', 'const zzz = 10;');
assert.strictEqual(r.ok, false);
assert.match(r.error, /not found/);
assert.ok(r.suggestions === '' || typeof r.suggestions === 'string');
const near = ef.applyPatch(base, 'const c = 4;', 'const c = 5;');
assert.match(near.suggestions, /const c = 3;/, 'the closest line was offered: ' + near.suggestions);
ok('a missing span is refused and the closest real line is offered instead');

// empty old_string and delete-with-empty-new_string
assert.match(ef.applyPatch(base, '', 'x').error, /old_string is empty/);
r = ef.applyPatch(base, 'const c = 3;\n', '');
assert.strictEqual(r.ok, true);
assert.strictEqual(r.text, 'const a = 1;\nconst b = 2;\n');
ok('an empty old_string is refused, and an empty new_string deletes the span');

// ---- the file tool, with read-before-write ----
write('src/app.js', base);
ef.beginTurn();
let out = ef.patchFile(root, { path: 'src/app.js', old_string: 'const b = 2;', new_string: 'const b = 9;' });
assert.match(out, /^error: read src\/app\.js with read_file in this turn/, out);
assert.strictEqual(read('src/app.js'), base, 'the file was not touched');
ok('patching a file that was not read this turn is refused and the file is untouched');

const full = path.join(root, 'src/app.js');
ef.noteRead(full, fs.statSync(full).mtimeMs);
out = ef.patchFile(root, { path: 'src/app.js', old_string: 'const b = 2;', new_string: 'const b = 9;' });
assert.match(out, /^patched src\/app\.js \(1 place, exact match/, out);
assert.match(read('src/app.js'), /const b = 9;/);
ok('after reading it this turn, the patch applies and reports what it did');

// the file changed after the read: refuse rather than clobber
ef.beginTurn();
ef.noteRead(full, fs.statSync(full).mtimeMs);
await new Promise((r2) => setTimeout(r2, 12));
fs.writeFileSync(full, read('src/app.js') + 'const d = 4;\n');
out = ef.patchFile(root, { path: 'src/app.js', old_string: 'const b = 9;', new_string: 'const b = 10;' });
assert.match(out, /changed on disk since you read it/, out);
assert.match(read('src/app.js'), /const d = 4;/, 'the file still has the change made behind our back');
ok('a file that changed after the read is refused instead of silently overwritten');

// a new turn closes the read log again
ef.beginTurn();
out = ef.patchFile(root, { path: 'src/app.js', old_string: 'const b = 9;', new_string: 'const b = 11;' });
assert.match(out, /^error: read src\/app\.js/, 'a read from the previous turn does not count');
ok('reads do not carry across turns');

// paths cannot escape the work dir, and a missing file says to read it
ef.beginTurn();
assert.match(ef.patchFile(root, { path: '../../etc/passwd', old_string: 'a', new_string: 'b' }), /must stay inside the work dir/);
assert.match(ef.patchFile(root, { path: 'nope.js', old_string: 'a', new_string: 'b' }), /cannot read nope\.js/);
assert.match(ef.patchFile(root, { path: 'src/app.js', old_string: 'a' }), /new_string is required/);
ok('an escaping path, a missing file and a missing new_string are each refused with a reason');

// the tool is in the live tool list
const agent = await import('../agent.js');
const spec = agent.TOOLS.find((t) => t.function.name === 'patch');
assert.ok(spec, 'patch is in the live tool list');
assert.deepStrictEqual(spec.function.parameters.required, ['path', 'old_string', 'new_string']);
assert.ok(agent.TOOLS.length >= 85, 'tool list grew: ' + agent.TOOLS.length);
ok('patch is registered with the model with the arguments it needs (' + agent.TOOLS.length + ' tools)');

console.log('\npatch: ' + n + ' checks passed');
fs.rmSync(root, { recursive: true, force: true });
