// End-to-end inside Arow: argument repair and argument refusal happen inside the real loop.
// Run: node test/e2e-args.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-args-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, rawArgs) => ({ content: '', tool_calls: [{ id: 'a' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: rawArgs } }] });

// The model sends arguments the way models actually do: a number where text belongs, a code fence,
// and a wrong key name.
const script = [
  call('write_file', '```json\n{"path": "out.txt", "content": 123}\n```'),
  call('read_file', '{"file": "out.txt"}'),
  call('tool_help', '{"tool": "read_file"}'),
  { content: 'Ho gaya: file likh di, aur galat argument ka naam bata diya.' },
];
const toolResults = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') toolResults.push(String(last.content));
    return reply(script.shift() || { content: 'bas itna hi.' });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;
const res = await agent.converse(session, 'out.txt banao aur usme 123 likho');
assert.ok(res, 'the turn ran');

// 1. the fenced JSON was parsed and the number was coerced to text
const file = path.join(process.env.HUB_WORK, 'out.txt');
assert.strictEqual(fs.readFileSync(file, 'utf8'), '123', 'the file has the text 123');
assert.ok(toolResults.some((t) => /^wrote out\.txt \(3 bytes\)/.test(t)), 'the tool reported writing 3 bytes: ' + JSON.stringify(toolResults));
console.log('ok - a fenced argument string and a numeric content were repaired inside the loop, and the file is right');

// 2. the wrong argument name was refused, with the real name offered
const refused = toolResults.find((t) => t.startsWith('error: unknown argument'));
assert.match(String(refused), /unknown argument "file" for read_file/);
assert.match(String(refused), /It accepts: path/);
console.log('ok - the wrong key was refused inside the loop: ' + refused);

// 3. and the model could look the tool up instead of guessing again
const help = toolResults.find((t) => /^- path \(string/m.test(t));
assert.match(String(help), /read_file:/);
console.log('ok - tool_help answered with the real arguments');

console.log('\ne2e args: all checks passed');
