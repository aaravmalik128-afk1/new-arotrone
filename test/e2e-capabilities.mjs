// End-to-end: the model asks for a desktop screenshot and gets the real reason, inside the loop.
// Run: node test/e2e-capabilities.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-caps-e2e-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
delete process.env.DISPLAY; delete process.env.WAYLAND_DISPLAY; delete process.env.XAI_API_KEY;
globalThis.__HUBKEYS = { nvidia: 'test-key' };

const reply = (message) => new Response(JSON.stringify({ choices: [{ message }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const call = (name, args) => ({ content: '', tool_calls: [{ id: 'q' + Math.random().toString(36).slice(2, 6), type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
const script = [
  call('tool_search', { query: 'control the desktop mouse' }),
  call('computer_use', { action: 'screenshot' }),
  call('x_search', { query: 'kuch bhi' }),
  { content: 'Desktop yahan nahi hai, aur X search paid key maangta hai.' },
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
await agent.converse(session, 'desktop screenshot lo aur X par search karo');

assert.match(String(toolResults[0]), /computer_use/, 'tool_search found it: ' + toolResults[0]);
assert.match(String(toolResults[1]), /^unavailable: this hub runs on a headless server/, 'the gate answered: ' + toolResults[1]);
assert.match(String(toolResults[2]), /^unavailable: no xAI key/, 'the paid gate answered: ' + toolResults[2]);
console.log('ok - inside the loop, computer_use and x_search both answered with the real reason');

// nothing was written and nothing was faked
assert.ok(!fs.existsSync(path.join(process.env.HUB_WORK, 'screen.png')));
console.log('ok - no screenshot file was invented on disk');

console.log('\ne2e capabilities: all checks passed');
