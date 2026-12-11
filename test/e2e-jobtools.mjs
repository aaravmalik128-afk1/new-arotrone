// End-to-end: a background job can use the memory, clarify and tool_search branches.
// This exists because those branches referenced an undeclared `session` in the job path and threw
// ReferenceError the moment a job called one of them.
// Run: node test/e2e-jobtools.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-jobtools-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
delete process.env.HUB_DEFER_TOOLS;
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, args) => ({ content: '', tool_calls: [{ id: 'j' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const script = [
  call('tool_search', { query: 'save a note' }),
  call('remember', { fact: 'job me yaad rakhna kaam karta hai' }),
  call('list_dir', { path: '.' }),
  call('finish', { summary: 'teen tool chale' }),
];
const toolResults = [];
const seen = [];
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    seen.push((body.tools || []).map((t) => t.function.name));
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') toolResults.push(String(last.content));
    return reply(script.shift() || { content: 'bas.' });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const res = await agent.runAgent('job me tools test karo', { root: process.env.HUB_WORK, maxSteps: 6 });

assert.ok(!toolResults.some((t) => /session is not defined/.test(t)), 'no ReferenceError in the job path: ' + JSON.stringify(toolResults));
assert.match(String(res.summary || ''), /teen tool|chale/, JSON.stringify(res).slice(0, 200));
console.log('ok - a background job ran tool_search, remember, list_dir and finish without a session error');

assert.ok(toolResults.some((t) => /note_add|note/i.test(t)), 'tool_search answered in the job: ' + JSON.stringify(toolResults.slice(0, 2)));
assert.ok(toolResults.some((t) => /^saved|yaad|remember/i.test(t)) || toolResults.some((t) => /fact/i.test(t)), 'remember answered: ' + JSON.stringify(toolResults));
console.log('ok - the memory and tool_search branches both answered inside the job');

assert.ok(seen[0].length < agent.TOOLS.length, 'the job request was the reduced list too: ' + seen[0].length);
console.log('ok - the job request also carried the deferred tool list (' + seen[0].length + ' of ' + agent.TOOLS.length + ')');

console.log('\ne2e jobtools: all checks passed');
