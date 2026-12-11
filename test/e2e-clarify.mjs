// End-to-end inside Arow: the model checks the catalog, then asks a real question with buttons.
// Run: node test/e2e-clarify.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-clarify-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, args) => ({ content: '', tool_calls: [{ id: 'c' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const script = [
  call('manage_catalog', { action: 'providers' }),
  call('clarify', { question: 'Report kis format me chahiye?', options: ['PDF', 'DOCX'] }),
  { content: 'Sawaal pooch liya, jawab ka wait kar raha hu.' },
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
const cl = await import('../clarify.js');
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;
const res = await agent.converse(session, 'ek report banao');

// the catalog answered with the real registry
assert.match(String(toolResults[0]), /- nvidia \(aka nim, nemotron\): chat_completions/);
assert.match(String(toolResults[0]), /key yes/);
console.log('ok - manage_catalog answered from the live provider registry inside the loop');

// the question is pending on the session, ready for the channel to render
assert.ok(session.clarify, 'the session carries the pending question');
assert.deepStrictEqual(session.clarify.options, ['PDF', 'DOCX']);
const kb = cl.clarifyKeyboard(session.clarify);
assert.strictEqual(kb.inline_keyboard.length, 2);
console.log('ok - clarify left a pending question with two buttons for the chat to render');

// the tap turns back into the user's answer, and the question is consumed once
const answer = cl.clarifyAnswer(cl.takeClarify(session), 'cl:0');
assert.strictEqual(answer, 'PDF');
assert.strictEqual(session.clarify, undefined);
console.log('ok - a tap maps to the answer text and the question is consumed once');

console.log('\ne2e clarify: all checks passed');
