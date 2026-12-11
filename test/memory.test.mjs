// Bounded memory: caps, patch/remove, frozen snapshot, review pass, and a real restart round trip.
// Run: node test/memory.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-mem-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
process.env.HUB_MEM_REVIEW = '2';
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const mem = await import('../memory.js');
let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' - ' + m); };

const s = { messages: [{ role: 'system', content: 'sys' }], facts: [], profile: [] };

// 1. add + usage
let r = mem.memoryTool({ target: 'notes', action: 'add', content: 'He is preparing for SSC GD 2027.' }, s);
assert.match(r, /saved to notes/, r);
r = mem.memoryTool({ target: 'profile', action: 'add', content: 'Wants replies in Roman Hinglish, short.' }, s);
assert.match(r, /saved to profile/, r);
assert.strictEqual(mem.usageOf(s, 'notes').count, 1);
ok('add writes to the right store with a usage percentage');

// 2. duplicate refused
r = mem.memoryTool({ target: 'notes', action: 'add', content: 'He is preparing for SSC GD 2027.' }, s);
assert.match(r, /already saved/);
ok('duplicate entry not stored twice');

// 3. secrets refused
r = mem.memoryTool({ target: 'notes', action: 'add', content: 'his groq key is gsk_abcdefghijklmnop' }, s);
assert.match(r, /secret/);
ok('secrets refused');

// 4. patch replaces a span, keeps the rest
r = mem.memoryTool({ target: 'notes', action: 'patch', old_text: 'SSC GD 2027', content: 'SSC GD 2027 (exam in March)' }, s);
assert.match(r, /patched notes/, r);
assert.match(s.facts[0], /exam in March/);
assert.match(s.facts[0], /^He is preparing/, 'the rest of the entry survived');
ok('patch replaces one span and keeps the entry');

// 5. patch with text that is not there
r = mem.memoryTool({ target: 'notes', action: 'patch', old_text: 'nonsense text', content: 'x' }, s);
assert.match(r, /no notes entry contains/);
ok('patch of missing text refused');

// 6. the cap is a hard wall, and it tells the model to consolidate
const big = 'x'.repeat(300);
for (let i = 0; i < 8; i++) mem.memoryTool({ target: 'notes', action: 'add', content: big + ' entry ' + i }, s);
const before = mem.usageOf(s, 'notes');
r = mem.memoryTool({ target: 'notes', action: 'add', content: big + ' overflow' }, s);
assert.match(r, /holds 2200|would be \d+ chars/, 'over-cap write refused: ' + r);
assert.ok(mem.usageOf(s, 'notes').used <= 2200, 'never exceeds the cap');
assert.strictEqual(mem.usageOf(s, 'notes').used, before.used, 'a refused write changes nothing');
ok('cap enforced, nothing written past it (' + before.used + '/' + before.cap + ')');

// 7. remove makes room again
r = mem.memoryTool({ target: 'notes', action: 'remove', match: 'entry 0' }, s);
assert.match(r, /removed 1 entry/, r);
r = mem.memoryTool({ target: 'notes', action: 'add', content: big + ' overflow' }, s);
assert.match(r, /saved to notes/, 'after removing an entry the write fits: ' + r);
ok('remove frees space, then the write lands');

// 8. batch operations, one target
r = mem.memoryTool({ target: 'profile', operations: [
  { action: 'add', content: 'Dislikes markdown in replies.' },
  { action: 'add', content: 'Prefers plain text, no bullet lists.' },
  { action: 'add', target: 'notes', content: 'wrong target' },
] }, s);
assert.match(r, /saved to profile/);
assert.match(r, /one top-level target/);
assert.strictEqual(mem.usageOf(s, 'profile').count, 3);
ok('batch works and refuses a mixed target');

// 9. frozen snapshot: the prompt block does not move when memory changes mid-session
const block = mem.freeze(s);
const blockNow = s.memBlock;
mem.memoryTool({ target: 'notes', action: 'add', content: 'Something learned after the session started.' }, s);
assert.strictEqual(s.memBlock, blockNow, 'the frozen block is untouched by a later write');
assert.match(mem.renderBlock(s), /Something learned after the session started/, 'a live render does show it');
assert.match(block, /MEMORY \(your notes\) \[\d+% - \d+\/2200 chars\]/, 'header carries usage');
assert.match(block, /USER PROFILE/);
assert.match(block, /\n§\n/, 'entries are separated');
ok('memory is frozen at session start and the live state still renders');

// 10. search over saved history
s.messages.push({ role: 'user', content: 'vpsfree ka sponsor step aaj nahi hua' }, { role: 'assistant', content: 'Them sponsor step is manual.' });
r = mem.memoryTool({ target: 'notes', action: 'search', query: 'sponsor step' }, s);
assert.match(r, /match\(es\) in saved history/);
assert.match(r, /sponsor step/);
ok('search finds an earlier message instead of guessing');

// 11. the review pass: it may only touch memory, and it writes into the right stores
const rs = { messages: [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'Bhai replies chhote rakho, markdown mat lagao. Aur mera exam March me hai.' },
  { role: 'assistant', content: 'Theek hai.' },
], facts: [], profile: [] };
const calls = [];
const fakeChat = async (messages, opts) => {
  calls.push(opts.tools.map((t) => t.function.name));
  if (calls.length === 1) return { message: { content: '', tool_calls: [
    { id: 'm1', function: { name: 'memory', arguments: JSON.stringify({ target: 'profile', operations: [{ action: 'add', content: 'Wants short replies with no markdown.' }] }) } },
    { id: 'm2', function: { name: 'run_shell', arguments: JSON.stringify({ cmd: 'echo hi' }) } },
  ] } };
  return { message: { content: 'NOTHING TO SAVE' } };
};
const rev = await mem.runMemoryReview({ session: rs, chatFn: fakeChat, log: () => {} });
assert.strictEqual(calls[0].join(','), 'memory', 'review sees only the memory tool');
assert.deepStrictEqual(rev.changed, ['batch profile'], 'only the memory write counted: ' + JSON.stringify(rev.changed));
assert.strictEqual(rs.profile.length, 1, 'profile entry landed');
ok('review writes memory and blocks every other tool');

// 12. across a restart: a saved entry is in the next session's prompt block
const agent = await import('../agent.js');
const s1 = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await s1.ready;
agent.TOOLS.length; // tool list built
const addOut = mem.memoryTool({ target: 'profile', action: 'add', content: 'Wants Roman Hinglish, short, no markdown.' }, s1);
assert.match(addOut, /saved to profile/, addOut);
await agent.flushMemory(s1);
const onDisk = JSON.parse(fs.readFileSync(path.join(tmp, 'memory.json'), 'utf8'));
assert.ok((onDisk.profile || []).length >= 1, 'profile store persisted to memory.json');
// a second process is simulated by a session object that only reads from disk
const s2 = agent.newSession(process.env.HUB_WORK, 'admin');
const loaded = await (await import('../mem.js')).loadMem();
s2.facts = loaded.facts; s2.profile = loaded.profile;
const block2 = mem.freeze(s2);
assert.match(block2, /Wants Roman Hinglish, short, no markdown/, 'the next session starts with the saved profile');
ok('memory survives a restart and lands in the next session prompt');

// 13. the review fires on its own turn counter
const s3 = { messages: [], facts: [], profile: [], persist: () => {} };
mem.bumpMemoryTurn(s3); assert.strictEqual(mem.memoryReviewDue(s3), false);
mem.bumpMemoryTurn(s3); assert.strictEqual(mem.memoryReviewDue(s3), true);
let ran = 0;
assert.strictEqual(mem.scheduleMemoryReview(s3, async () => { ran++; return { message: { content: 'NOTHING TO SAVE' } }; }, () => {}), true);
assert.strictEqual(s3.turnsSinceMemory, 0, 'counter reset when queued');
await new Promise((r) => setTimeout(r, 200));
assert.strictEqual(ran, 1);
ok('memory review runs every N user turns and resets');

console.log(`\nmemory: ${n} checks passed`);
fs.rmSync(tmp, { recursive: true, force: true });
