// End-to-end: the model works a card through the board in one real turn.
// Run: node test/e2e-kanban.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-kanban-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, args) => ({ content: '', tool_calls: [{ id: 'k' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const script = [
  call('kanban', { action: 'create', title: 'Q4 report', body: 'numbers se report banao' }),
  call('kanban', { action: 'comment', id: 'k1', text: 'numbers aa gaye' }),
  call('kanban', { action: 'complete', id: 'k1', note: 'report bhej di' }),
  { content: 'Card k1 bana ke complete kar diya.' },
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
await agent.converse(session, 'Q4 report ka card banao aur complete karo');

const board = JSON.parse(fs.readFileSync(path.join(tmp, 'hubmem', 'kanban.json'), 'utf8'));
assert.strictEqual(board.cards.length, 1);
assert.strictEqual(board.cards[0].id, 'k1');
assert.strictEqual(board.cards[0].status, 'done');
assert.strictEqual(board.cards[0].comments.length, 2, 'the comment and the completion note: ' + JSON.stringify(board.cards[0].comments));
assert.match(toolResults[0], /created #k1/);
console.log('ok - the model created a card, commented on it and completed it, and the board on disk says so');

// the card is readable back through the same tool
const shown = (await import('../kanban.js')).kanbanTool({ action: 'show', id: 'k1' });
assert.match(shown, /#k1 \[done\] Q4 report/);
assert.match(shown, /report bhej di/);
console.log('ok - the card reads back with its history');

console.log('\ne2e kanban: all checks passed');
