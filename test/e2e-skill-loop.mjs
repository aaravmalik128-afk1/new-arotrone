// End-to-end inside Arow: the real agent loop, the real tool dispatch, a stubbed provider.
// Proves skill_manage is reachable from a chat turn and that the review pass fires and writes.
// Run: node test/e2e-skill-loop.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
process.env.HUB_SKILL_NUDGE = '1'; // review after one tool call, so the loop can be observed
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
globalThis.__HUBKEYS = { nvidia: 'test-key' };

// ---- stub provider: answers the nvidia endpoint the router calls ----
let chatCalls = 0;
const bodies = [];
const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'nvidia/nemotron-3.5-super-vl-120b-a12b' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (u.endsWith('/chat/completions')) {
    const body = JSON.parse(opts.body || '{}'); bodies.push(body); chatCalls++;
    const toolNames = (body.tools || []).map((t) => t.function.name);
    // 1) the task turn: one harmless tool call, then a plain answer
    if (chatCalls === 1) return reply({ content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'list_dir', arguments: JSON.stringify({ path: '.' }) } }] });
    if (chatCalls === 2) return reply({ content: 'Kaam ho gaya: folder dekha.' });
    // 3) the review pass: it may only see skill_manage, and it writes a skill
    if (toolNames.length === 1 && toolNames[0] === 'skill_manage') {
      return reply({ content: '', tool_calls: [{ id: 't2', type: 'function', function: { name: 'skill_manage', arguments: JSON.stringify({ action: 'create', name: 'demo-class-skill', description: 'Do the demo class of task the way this chat just did it', body: 'Steps.\n\n1. List the work dir first.\n2. Say plainly what you did.\n\nPitfall: claiming a result without a tool result is a lie; read before you claim.' }) } }] });
    }
    return reply({ content: 'NOTHING TO SAVE' });
  }
  throw new Error('unexpected fetch ' + u);
};

const agent = await import('../agent.js');
const skills = await import('../skills.js');

// the tool is registered in the live tool list, before the self-written tools can shadow it
const names = agent.TOOLS.map((t) => t.function.name);
assert.ok(names.includes('skill_manage'), 'skill_manage is in the live tool list');
console.log('ok - tool list has skill_manage (' + names.length + ' tools)');

// a chat turn runs, dispatches a tool, and schedules the review
const session = agent.sessionFor('admin', { role: 'admin', root: process.env.HUB_WORK });
await session.ready;
const res = await agent.converse(session, 'demo kaam karo: folder dekho');
assert.match(String(res.reply), /Kaam ho gaya/, 'the chat turn returned the model answer: ' + res.reply);
console.log('ok - chat turn ran through the real loop, ' + res.toolCalls + ' tool call(s), providers ' + res.providers.join(','));

// the review fires on its own, through the same provider path, and writes into the library
await new Promise((r) => setTimeout(r, 400));
const written = path.join(tmp, 'skills', 'demo-class-skill', 'SKILL.md');
assert.ok(fs.existsSync(written), 'review wrote the skill on disk');
const text = fs.readFileSync(written, 'utf8');
assert.match(text, /^---\nname: demo-class-skill/, 'frontmatter written by the review');
console.log('ok - review pass ran on its own and created demo-class-skill');
console.log('    review saw tools: ' + JSON.stringify(bodies[bodies.length - 1].tools.map((t) => t.function.name)));

// the new skill is in the prompt index of the next session, by name and one-liner only
const s2 = agent.newSession(process.env.HUB_WORK, 'admin');
const sys = s2.messages[0].content;
assert.match(sys, /- demo-class-skill: Do the demo class of task/, 'new skill appears in the prompt index');
assert.ok(!/Pitfall: claiming a result/.test(sys), 'the body is not in the prompt, only the one-liner');
console.log('ok - next session prompt carries the index line, not the body');

// the body is loadable on demand with use_skill, and loading records the read
const t4 = await import('../tools4.js');
s2.skillReads = new Set();
const loaded = await t4.tool4('use_skill', { name: 'demo-class-skill' }, { root: process.env.HUB_WORK, session: s2 });
assert.match(String(loaded), /Pitfall: claiming a result/, 'use_skill returns the body');
assert.ok(s2.skillReads.has('demo-class-skill'), 'loading records the read for read-before-write');
console.log('ok - use_skill loads the body and records the read');

console.log('\ne2e skill loop: all checks passed (' + chatCalls + ' model calls)');
fs.rmSync(tmp, { recursive: true, force: true });
