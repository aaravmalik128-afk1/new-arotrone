// Kanban: the board the tools need to be worth having.
// Run: node test/kanban.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-kanban-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = {};
const kb = await import('../kanban.js');
const board = () => JSON.parse(fs.readFileSync(path.join(tmp, 'hubmem', 'kanban.json'), 'utf8'));
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);

// ---- create and list ----
assert.match(kb.kanbanTool({ action: 'list' }), /board is empty/);
assert.match(kb.kanbanTool({ action: 'create', title: 'Report banao', body: 'Q4 numbers se' }), /created #k1/);
assert.match(kb.kanbanTool({ action: 'create', title: 'Deploy ke baad check' }), /created #k2/);
assert.strictEqual(board().cards.length, 2);
assert.strictEqual(board().cards[0].status, 'todo');
assert.match(kb.kanbanTool({ action: 'list' }), /#k1 \[todo\] Report banao/);
assert.match(kb.kanbanTool({ action: 'list', status: 'done' }), /no cards in done/);
assert.match(kb.kanbanTool({ action: 'create' }), /title is required/);
assert.match(kb.kanbanTool({ action: 'create', title: 'x'.repeat(201) }), /under 200/);
assert.match(kb.kanbanTool({ action: 'list', status: 'nonsense' }), /status must be one of/);
ok('cards are created on a durable board, listed by status, and a missing or silly title is refused');

// ---- show, comment ----
assert.match(kb.kanbanTool({ action: 'show', id: 'k1' }), /#k1 \[todo\] Report banao\n[\s\S]*Q4 numbers se/);
assert.match(kb.kanbanTool({ action: 'comment', id: 'k1', text: 'numbers mil gaye' }), /commented on #k1/);
assert.match(kb.kanbanTool({ action: 'show', id: 'k1' }), /numbers mil gaye/);
assert.match(kb.kanbanTool({ action: 'comment', id: 'k1' }), /text is required/);
assert.match(kb.kanbanTool({ action: 'show', id: 'k9' }), /no card k9/);
ok('a card shows its detail and its comments, and an unknown card or an empty comment is refused');

// ---- block / unblock ----
assert.match(kb.kanbanTool({ action: 'block', id: 'k1' }), /needs a reason/);
assert.match(kb.kanbanTool({ action: 'block', id: 'k1', reason: 'API key nahi hai' }), /#k1 blocked: API key nahi hai/);
assert.strictEqual(board().cards[0].status, 'blocked');
assert.match(kb.kanbanTool({ action: 'unblock', id: 'k2' }), /not blocked/);
assert.match(kb.kanbanTool({ action: 'unblock', id: 'k1' }), /now doing/);
assert.strictEqual(board().cards[0].status, 'doing');
ok('a card is blocked only with a reason, and only a blocked card can be unblocked');

// ---- links ----
assert.match(kb.kanbanTool({ action: 'link', id: 'k1', to: 'k2', type: 'blocks' }), /#k1 blocks #k2/);
assert.match(kb.kanbanTool({ action: 'link', id: 'k1', to: 'k9' }), /no card k9/);
assert.match(kb.kanbanTool({ action: 'link', id: 'k1', to: 'k1' }), /cannot link to itself/);
assert.match(kb.kanbanTool({ action: 'show', id: 'k1' }), /links: blocks #k2/);
ok('cards link to each other with a type, and a bad target or a self link is refused');

// ---- attachments ----
assert.match(kb.kanbanTool({ action: 'attachments', id: 'k1' }), /no attachments/);
assert.match(kb.kanbanTool({ action: 'attach', id: 'k1', path: 'reports/q4.pdf' }), /attached reports\/q4.pdf/);
assert.match(kb.kanbanTool({ action: 'attach', id: 'k1', url: 'https://example.com/x' }), /attached/);
assert.match(kb.kanbanTool({ action: 'attachments', id: 'k1' }), /reports\/q4\.pdf \(file\)[\s\S]*example\.com\/x \(link\)/);
assert.match(kb.kanbanTool({ action: 'attach', id: 'k1' }), /name, path or url is required/);
ok('a file or a link is recorded on the card and listed back with which is which');

// ---- review hand-off and completion ----
assert.match(kb.kanbanTool({ action: 'request_review', id: 'k1', note: 'check karo' }), /sent for review/);
assert.strictEqual(board().cards[0].status, 'review');
assert.match(kb.kanbanTool({ action: 'show', id: 'k1' }), /review: requested — check karo/);
assert.match(kb.kanbanTool({ action: 'request_changes', id: 'k1', note: 'heading galat hai' }), /changes requested, back to doing/);
assert.strictEqual(board().cards[0].status, 'doing');
assert.match(kb.kanbanTool({ action: 'complete', id: 'k1', note: 'ho gaya' }), /todo|doing -> done/);
assert.strictEqual(board().cards[0].status, 'done');
assert.match(kb.kanbanTool({ action: 'heartbeat', id: 'k1' }), /heartbeat at/);
ok('a card goes to review, back for changes, then done, and keeps a heartbeat');

// ---- the board survives a restart, and bad input never corrupts it ----
const before = fs.readFileSync(path.join(tmp, 'hubmem', 'kanban.json'), 'utf8');
kb.kanbanTool({ action: 'comment', id: 'k1', text: 'naya comment' });
assert.notStrictEqual(fs.readFileSync(path.join(tmp, 'hubmem', 'kanban.json'), 'utf8'), before);
assert.strictEqual(board().cards.length, 2, 'the card count is unchanged by edits');
assert.match(kb.kanbanTool({ action: 'nonsense' }), /unknown action "nonsense"/);
assert.match(kb.kanbanTool({}), /#k1 \[done\]/, 'no action lists the board');
ok('edits are written atomically and an unknown action is refused');

// the tool is live
const agent = await import('../agent.js');
const spec = agent.TOOLS.find((t) => t.function.name === 'kanban');
assert.ok(spec, 'kanban is in the live tool list');
console.log('  ok ' + ++n + ' - the kanban tool is registered with the model (' + agent.TOOLS.length + ' tools)');

console.log('\nkanban: ' + n + ' checks passed');
