// End-to-end inside Arow: search, read, patch as one real turn.
// Run: node test/e2e-search.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-search-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(path.join(process.env.HUB_WORK, 'src'), { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

fs.writeFileSync(path.join(process.env.HUB_WORK, 'src/settings.js'), 'export const retries = 3;\nexport const timeout = 30;\n');
fs.writeFileSync(path.join(process.env.HUB_WORK, 'README.md'), 'Retries are configured in src/settings.js\n');

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, args) => ({ content: '', tool_calls: [{ id: 's' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const script = [
  call('search_files', { pattern: 'retries', glob: '**/*.js' }),
  call('read_file', { path: 'src/settings.js' }),
  call('patch', { path: 'src/settings.js', old_string: 'export const retries = 3;', new_string: 'export const retries = 5;' }),
  { content: 'Retries 3 se 5 kar diye.' },
];
const toolResults = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') toolResults.push(String(last.content));
    return reply(script.shift() || { content: 'bas.' });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;
await agent.converse(session, 'retries badal do 3 se 5');

const found = toolResults[0];
assert.match(found, /src\/settings\.js:1: export const retries = 3;/);
assert.ok(!/README\.md/.test(found), 'the glob kept the markdown out: ' + found);
console.log('ok - the search found the setting in the js file and skipped the markdown mention');

assert.strictEqual(fs.readFileSync(path.join(process.env.HUB_WORK, 'src/settings.js'), 'utf8'), 'export const retries = 5;\nexport const timeout = 30;\n');
assert.ok(toolResults.some((t) => /^patched src\/settings\.js \(1 place/.test(t)), JSON.stringify(toolResults));
console.log('ok - search, read and patch ran as one real turn and the file on disk is right');

console.log('\ne2e search: all checks passed');
