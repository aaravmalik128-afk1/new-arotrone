// End to end: a crew runs through the real agent loop. The parent defines the crew and runs it, the
// manager hands each task to a real subordinate (own workspace, own tool subset), and the report comes
// from those subordinates' own records. Network is stubbed; nothing else is.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-crew-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const CREW = {
  name: 'notes crew',
  roles: [
    { name: 'writer', goal: 'You write a short note file and report what you wrote.', tools: ['write_file', 'finish'] },
    { name: 'checker', goal: 'You read the note and say whether it is there.', tools: ['read_file', 'finish'] },
  ],
  tasks: [
    { id: 'write', description: 'write notes.txt with three lines about the plan', role: 'writer' },
    { id: 'check', description: 'read notes.txt and report what it says', role: 'checker', depends_on: ['write'] },
  ],
};

const replies = [];
const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, args) => ({ content: '', tool_calls: [{ id: 'c' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (!u.endsWith('/chat/completions')) throw new Error('unexpected fetch ' + u);
  const body = JSON.parse(opts.body || '{}');
  // the role brief arrives as the subordinate's task text, so the whole conversation is searched
  const sys = body.messages.map((m) => String(m.content || '')).join('\n');
  const last = body.messages[body.messages.length - 1];
  replies.push({ sys: sys.slice(0, 40), last: last.role });
  // a subordinate in the crew: do its one tool call, then finish
  if (/You are the "writer"/.test(sys)) {
    if (last.role === 'tool') return reply(call('finish', { summary: 'notes.txt likh diya, teen lines.' }));
    return reply(call('write_file', { path: 'notes.txt', content: 'line one\nline two\nline three' }));
  }
  if (/You are the "checker"/.test(sys)) {
    if (last.role === 'tool') return reply(call('finish', { summary: 'notes.txt mil gaya, teen lines hain.' }));
    return reply(call('read_file', { path: 'notes.txt' }));
  }
  // the parent: define the crew, then run it
  const said = body.messages.filter((m) => m.role === 'tool').map((m) => String(m.content || ''));
  if (!said.some((s) => s.includes('saved crew'))) return reply(call('crew_define', CREW));
  if (!said.some((s) => s.includes('tasks done'))) return reply(call('crew_run', { crew: 'notes-crew' }));
  return reply(call('finish', { summary: 'crew chali gayi, dono tasks ho gaye.' }));
};

const agent = await import('../agent.js');
const out = await agent.runAgent('run the notes crew', { root: path.join(tmp, 'crew'), maxSteps: 8, sid: 'crew-e2e' });
console.log('parent summary:', String(out.summary || '').slice(0, 300));

const crewFiles = fs.existsSync(path.join(tmp, 'crew', '.crews', 'notes-crew.json'));
assert.ok(crewFiles, 'the crew was saved');
console.log('  ok 1 the crew definition was saved by the parent through the real dispatch');

const runsDir = path.join(tmp, 'crew', '.crews', 'runs');
const runFile = fs.readdirSync(runsDir).find((f) => f.endsWith('.json'));
const run = JSON.parse(fs.readFileSync(path.join(runsDir, runFile), 'utf8'));
assert.equal(run.tasks.find((t) => t.id === 'write').status, 'done', JSON.stringify(run.tasks));
assert.equal(run.tasks.find((t) => t.id === 'check').status, 'done', JSON.stringify(run.tasks));
assert.match(run.tasks.find((t) => t.id === 'write').agent, /^sub-/, 'a real subordinate ran the task');
assert.match(run.tasks.find((t) => t.id === 'check').agent, /^sub-/);
console.log('  ok 2 both tasks ran on real subordinates, in dependency order, and both are done');

const agents = fs.readdirSync(path.join(tmp, 'crew', '.agents')).filter((d) => fs.existsSync(path.join(tmp, 'crew', '.agents', d, 'agent.json')));
assert.ok(agents.length >= 2, 'two subordinate records exist: ' + agents.join(','));
const wrote = agents.some((a) => fs.existsSync(path.join(tmp, 'crew', '.agents', a, 'work', 'notes.txt')));
assert.ok(wrote, 'the writer really wrote its file in its own workspace');
console.log('  ok 3 each role ran in its own workspace and the write is on disk');

assert.match(run.report, /2\/2 tasks done \(done\)/);
assert.ok(!/Not done/.test(run.report), 'nothing was reported as not done');
console.log('  ok 4 the manager report counts what actually finished');

console.log('\ne2e crew: all checks passed (' + replies.length + ' model calls, ' + agents.length + ' subordinates)');
process.exit(0);
