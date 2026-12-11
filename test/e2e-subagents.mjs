// End to end: a subordinate agent runs through the real agent loop, in its own workspace, with its own
// tool subset enforced at dispatch, and its result is read back from the record. Provider is stubbed.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-sub-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const seenTools = [];
const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}');
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') {
      // the forbidden call came back as an error, and the write came back with a proof line
      for (const m of body.messages) if (m.role === 'tool') seenTools.push(String(m.content || '').slice(0, 160));
      return reply({ content: '', tool_calls: [{ id: 'c9', type: 'function', function: { name: 'finish', arguments: JSON.stringify({ summary: 'notes.txt likh diya.' }) } }] });
    }
    return reply({ content: '', tool_calls: [
      { id: 'c1', type: 'function', function: { name: 'web_search', arguments: JSON.stringify({ query: 'x' }) } },
      { id: 'c2', type: 'function', function: { name: 'write_file', arguments: JSON.stringify({ path: 'notes.txt', content: 'found three sources' }) } },
    ] });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const subs = await import('../subagents.js');

// one subordinate, allowed only write_file and finish
const out = await agent.runAgent('write notes.txt in your workspace', { root: path.join(tmp, 'subwork'), maxSteps: 4, sid: 'sub-e2e', only: new Set(['write_file', 'finish']) });
const all = seenTools.join(' | ');
assert.match(all, /this agent may not use web_search/);
console.log('  ok 1 the tool subset is enforced at dispatch, not asked for politely');
assert.ok(fs.existsSync(path.join(tmp, 'subwork', 'notes.txt')), 'the allowed write landed');
console.log('  ok 2 the allowed tool still ran and wrote its file');
assert.ok(out && out.summary, 'the run returned a summary');
console.log('  ok 3 the subordinate run returns a summary');

// and the claim check refuses to believe a finished subordinate that is not finished
const rec = { id: 'sub-e2e-1', status: 'running' };
const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-sub-rec-'));
fs.mkdirSync(path.join(root2, '.agents', rec.id), { recursive: true });
fs.writeFileSync(path.join(root2, '.agents', rec.id, 'agent.json'), JSON.stringify(rec));
assert.match(subs.checkSubordinateClaim(root2, [rec.id])[0], /running, not done/);
console.log('  ok 4 a subordinate still running fails the parent\'s claim check');
assert.deepEqual(subs.idsInText('sub-e2e-1 finished the job, sub-abc123 too'), ['sub-e2e-1', 'sub-abc123']);
console.log('  ok 5 subordinate ids are found in a summary so they can be checked');

console.log('\ne2e subagents: all checks passed (' + seenTools.length + ' tool results seen)');
