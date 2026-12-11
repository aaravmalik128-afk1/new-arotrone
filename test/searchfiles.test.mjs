// search_files: glob listing and content search with line numbers.
// Run: node test/searchfiles.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-search-data-'));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-search-'));
process.env.HUB_WORK = root;
const sf = await import('../searchfiles.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);
const write = (rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

write('src/app.js', 'function greet(name) {\n  return "hello " + name;\n}\n');
write('src/util.js', 'export const add = (a, b) => a + b;\n');
write('notes.md', '# Notes\nhello world\n');
write('node_modules/pkg/index.js', 'hello from a dependency that must not be searched\n');
write('.git/config', 'hello from git internals\n');
fs.writeFileSync(path.join(root, 'blob.bin'), Buffer.from([0x00, 0x01, 0x68, 0x65, 0x6c, 0x6c, 0x6f]));

// glob -> regex
assert.ok(sf.globToRegex('**/*.js').test('src/app.js'));
assert.ok(sf.globToRegex('*.js').test('app.js'));
assert.ok(!sf.globToRegex('*.js').test('src/app.js'), '* does not cross directories');
assert.ok(sf.globToRegex('src/{app,util}.js').test('src/util.js'));
ok('globs convert the way they read: ** crosses directories, * does not, {a,b} is a choice');

// content search, with line numbers and paths relative to the work dir
let out = sf.searchFiles(root, { pattern: 'hello' });
assert.match(out, /src\/app\.js:2: return "hello " \+ name;/);
assert.match(out, /notes\.md:2: hello world/);
assert.ok(!/node_modules/.test(out), 'dependencies are skipped: ' + out);
assert.ok(!/\.git/.test(out), 'git internals are skipped');
assert.ok(!/blob\.bin/.test(out), 'a binary file is skipped');
ok('a content search finds matches with file and line, and skips dependencies, git internals and binaries');

// glob narrows the search
out = sf.searchFiles(root, { pattern: 'hello', glob: '**/*.js' });
assert.match(out, /src\/app\.js/);
assert.ok(!/notes\.md/.test(out), 'the glob kept the markdown out');
ok('a glob narrows a content search to the files asked for');

// file mode
out = sf.searchFiles(root, { glob: '**/*.js' });
assert.match(out, /src\/app\.js/);
assert.match(out, /src\/util\.js/);
assert.ok(!/notes\.md/.test(out));
assert.ok(!/node_modules/.test(out));
ok('with no pattern, a glob lists the files and nothing else');

// case sensitivity and regex
assert.match(sf.searchFiles(root, { pattern: 'HELLO' }), /no match/);
assert.match(sf.searchFiles(root, { pattern: 'HELLO', ignore_case: true }), /hello/);
assert.match(sf.searchFiles(root, { pattern: 'function\\s+greet' }), /src\/app\.js:1/);
write('weird.txt', 'a(b and [unclosed\n');
assert.match(sf.searchFiles(root, { pattern: 'a(b' }), /weird\.txt:1/, 'an invalid regex is searched as plain text');
ok('case sensitivity, a real regex and a plain string with regex characters all behave');

// caps and safety
const many = Array.from({ length: 50 }, (_, i) => 'hit ' + i).join('\n');
write('many.txt', many);
out = sf.searchFiles(root, { pattern: 'hit', max_results: 5 });
assert.strictEqual(out.split('\n').filter((l) => l.includes('many.txt')).length, 5);
assert.match(out, /stopped at 5 matches/);
assert.match(sf.searchFiles(root, { pattern: 'hello', path: '../../etc' }), /must stay inside the work dir/);
assert.match(sf.searchFiles(root, { pattern: 'hello', path: 'nope' }), /no such path/);
assert.match(sf.searchFiles(root, { pattern: 'zzzznotfound' }), /no match for "zzzznotfound"/);
ok('matches are capped with a note, and an escaping path or a missing path is refused');

// the tool is live
const agent = await import('../agent.js');
const spec = agent.TOOLS.find((t) => t.function.name === 'search_files');
assert.ok(spec, 'search_files is in the live tool list');
console.log('  ok ' + ++n + ' - search_files is registered with the model (' + agent.TOOLS.length + ' tools)');

console.log('\nsearch_files: ' + n + ' checks passed');
fs.rmSync(root, { recursive: true, force: true });
