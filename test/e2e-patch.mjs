// End-to-end inside Arow: the real loop reads a file, then patches it, and the disk is right.
// Run: node test/e2e-patch.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-patch-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const file = path.join(process.env.HUB_WORK, 'config.txt');
fs.writeFileSync(file, 'alpha = 1\n    beta = 2\ngamma = 3\n');

const call = (name, args) => ({ content: '', tool_calls: [{ id: 'x' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
// one scripted response per model call, so the two turns cannot bleed into each other
let script = [];
const toolResults = [];
const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') toolResults.push(String(last.content));
    const step = script.shift();
    return reply(step || { content: 'Theek hai, aur kuch nahi.' });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;

// ---- turn 1: read, then patch with indentation the file does not have ----
script = [
  call('read_file', { path: 'config.txt' }),
  call('patch', { path: 'config.txt', old_string: '  beta = 2\n  gamma = 3', new_string: 'beta = 20\ngamma = 30' }),
  { content: 'Config update ho gaya: beta aur gamma badal diye.' },
];
const res = await agent.converse(session, 'config.txt me beta aur gamma update karo');
assert.match(String(res.reply), /ho gaya/, 'the turn finished: ' + res.reply);
console.log('ok - the chat turn ran read_file then patch through the real dispatch');

const after = fs.readFileSync(file, 'utf8');
assert.strictEqual(after, 'alpha = 1\n    beta = 20\n    gamma = 30\n', 'disk content: ' + JSON.stringify(after));
console.log('ok - the file on disk is exactly right, and the block kept its indentation');

const patched = toolResults.find((t) => t.startsWith('patched'));
assert.ok(patched, 'the patch tool reported: ' + JSON.stringify(toolResults));
assert.match(patched, /^patched config\.txt \(1 place, fuzzy match/);
console.log('ok - the patch tool said what it did: ' + patched);

// ---- turn 2: patch the same file without reading it first ----
const before = toolResults.length;
script = [
  call('patch', { path: 'config.txt', old_string: 'beta = 20', new_string: 'beta = 99' }),
  { content: 'Nahi kar paya, pehle padhna padega.' },
];
const res2 = await agent.converse(session, 'wahi file phir patch karo bina padhe');
assert.ok(res2, 'the second turn ran');
const refused = toolResults.slice(before).find((t) => t.startsWith('error:'));
assert.match(String(refused), /^error: read config\.txt with read_file in this turn/, 'the refusal inside the loop: ' + refused);
assert.strictEqual(fs.readFileSync(file, 'utf8'), after, 'nothing changed by the turn that did not read first');
console.log('ok - a patch with no read this turn was refused inside the loop and changed nothing');

console.log('\ne2e patch: all checks passed');
