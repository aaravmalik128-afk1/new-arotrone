// End-to-end inside Arow: a smaller request, and a tool the model fetched for itself.
// Run: node test/e2e-deferral.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-defer-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
delete process.env.HUB_DEFER_TOOLS;
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, args) => ({ content: '', tool_calls: [{ id: 'd' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const script = [
  call('tool_search', { query: 'save a note for later' }),
  call('note_add', { text: 'deferral test note' }),
  { content: 'Note save kar diya.' },
];
const seen = [];   // the tool list of each request
const toolResults = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    seen.push({ tools: (body.tools || []).map((t) => t.function.name), system: String(body.messages[0]?.content || '') });
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') toolResults.push(String(last.content));
    return reply(script.shift() || { content: 'bas.' });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;
// The turn's own words unlock a tool they name (deferral.js unlockForText), so this prompt must not
// name the tool the test wants to see deferred: the word "note" would load note_add before the first
// request and the reduced list would never be tested.
await agent.converse(session, 'kuch yaad rakh lo');

// 1. the first request was the reduced list
assert.ok(seen[0].tools.length < agent.TOOLS.length, seen[0].tools.length + ' of ' + agent.TOOLS.length);
assert.ok(seen[0].tools.includes('tool_search'));
assert.ok(!seen[0].tools.includes('note_add'), 'note_add was deferred at first');
console.log('ok - the first request carried ' + seen[0].tools.length + ' of ' + agent.TOOLS.length + ' tools');

// 2. the system prompt tells the model that tool_search exists
assert.match(seen[0].system, /call tool_search/);
console.log('ok - the prompt says a missing tool is one tool_search away');

// 3. the search found the note tool and the next request carried it
assert.match(String(toolResults[0]), /note_add/, 'search result: ' + toolResults[0]);
assert.ok(seen[1].tools.includes('note_add'), 'note_add was added to the next request');
assert.ok(seen[1].tools.length <= seen[0].tools.length + 4);
console.log('ok - tool_search added note_add for the next step (' + seen[1].tools.length + ' tools)');

// 4. the fetched tool actually ran
const notes = fs.existsSync(path.join(tmp, 'notes.json')) ? fs.readFileSync(path.join(tmp, 'notes.json'), 'utf8') : '';
const ran = toolResults.some((t) => /note/i.test(t) && !/^error/.test(t)) || /deferral test note/.test(notes);
assert.ok(ran, 'note_add ran: ' + JSON.stringify(toolResults));
console.log('ok - the tool it fetched ran and stored the note');

console.log('\ne2e deferral: all checks passed');
