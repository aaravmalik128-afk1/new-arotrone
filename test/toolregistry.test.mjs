// The tool registry: one table behind both loops.
//
// What this pins: every tool the model is offered has a handler row and a risk level, an unknown name is
// refused instead of half-run, the boundary gate stops a fetch tool before its handler runs, and the loop
// has no second way to reach a tool.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'registry-'));
process.env.HUB_DATA = dir;
process.env.HUB_WORK = dir;

const R = await import('../toolregistry.js');
const TOOLS = R.buildTools([]);

let pass = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log('ok', name); }
  catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; }
};

await t('every tool in the model list has a handler row', () => {
  const missing = TOOLS.map((x) => x.function.name).filter((n) => !R.TABLE.some((e) => e.match(n)));
  assert.deepEqual(missing, [], 'no handler for: ' + missing.join(', '));
});

await t('every tool declares a risk level', () => {
  const known = ['read', 'net', 'write', 'send', 'exec', 'control'];
  for (const x of TOOLS) assert.ok(known.includes(R.riskOf(x.function.name)), x.function.name + ' has no risk level');
});

await t('the tool list has no duplicate names', () => {
  const names = TOOLS.map((x) => x.function.name);
  assert.equal(new Set(names).size, names.length, 'a duplicate name would make dispatch ambiguous');
});

await t('an unknown tool is not handled, and is never guessed at', async () => {
  const ctx = { kind: 'chat', root: dir, env: process.env, sid: 'chat', allTools: TOOLS, toolState: {}, session: {}, host: {} };
  assert.equal(await R.dispatchTool('definitely_not_a_tool', {}, ctx), R.NOT_HANDLED);
});

await t('a fetch tool may not reach a private address', async () => {
  const denied = await R.beforeToolCall('read_page', { url: 'http://127.0.0.1:8080/admin' });
  assert.match(String(denied), /^error: /, 'the gate must refuse, not pass it through');
});

await t('a tool that does not fetch is not held to the fetch rule', async () => {
  assert.equal(await R.beforeToolCall('write_file', { path: 'a.txt', content: 'see http://127.0.0.1/x' }), null);
});

await t('the loop has no second way to reach a tool', () => {
  const src = fs.readFileSync(new URL('../agent.js', import.meta.url), 'utf8');
  assert.equal((src.match(/await dispatchTool\(/g) || []).length, 2, 'two loops, one dispatcher');
  // The only per-name line left in the loop is the flag for a loaded skill text, not a handler.
  const left = [...src.matchAll(/else if \(name === '([a-z_]+)'\)/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(left)], ['use_prompt_skill'], 'no handler chain is left in the loop');
});

console.log(pass + ' registry checks passed');
