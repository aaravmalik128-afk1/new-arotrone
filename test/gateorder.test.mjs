import assert from 'node:assert'; import fs from 'node:fs';
// Tonight's real bug: the origin gate was placed in the note chain, so it logged "refused" and then the
// tool ran anyway (a webhook turn registered a shell hook). A gate has to sit at the head of the chain
// that actually runs the tool, before the first handler.
//
// The handlers moved out of agent.js into toolregistry.js, so this test follows them: the loop still owns
// the gate, and the loop may only reach the registry through the call that comes after it.
const src = fs.readFileSync(new URL('../agent.js', import.meta.url), 'utf8');
const reg = fs.readFileSync(new URL('../toolregistry.js', import.meta.url), 'utf8');
// Both checks now live in one function, in order: origin first, then role.
const fn = src.slice(src.indexOf('export function gateCheck('), src.indexOf('export const ORIGIN_DENY_MSG'));
assert.ok(fn.length > 0, 'gateCheck exists');
assert.ok(fn.indexOf('originDeny(name, origin)') > 0, 'gateCheck checks the origin');
assert.ok(fn.indexOf('roleDeny(name, role') > fn.indexOf('originDeny(name, origin)'), 'origin is checked before role');

// The chat dispatch calls it before it dispatches anything.
const gate = src.indexOf('const gateMsg = gateCheck(name, session, session.role);');
assert.ok(gate > 0, 'the chat dispatch calls the gate');
const firstDispatch = src.indexOf('await dispatchTool(name, a, toolCtx)');
assert.ok(firstDispatch > gate, 'the chat gate comes before the dispatch');

// And so does the background job dispatch.
const jobGate = src.indexOf('const gateMsgJob = gateCheck(');
assert.ok(jobGate > 0, 'the job dispatch calls the gate');
const jobDispatch = src.indexOf('await dispatchTool(name, a, jobCtx)');
assert.ok(jobDispatch > jobGate, 'the job gate comes before its dispatch');

// Two loops, one dispatch function: nothing in the agent loop can run a tool by name around the gate.
assert.equal((src.match(/await dispatchTool\(/g) || []).length, 2, 'both loops go through the one dispatcher');
assert.equal(reg.match(/export async function dispatchTool\(/g).length, 1, 'there is exactly one dispatch path');
assert.ok(reg.indexOf('export async function dispatchTool(') > 0, 'the dispatcher lives in the registry');

// No second, later gate that could be the one doing the work while the head one is bypassed.
assert.equal(src.indexOf('if (originDeny(name, session.__origin))'), -1, 'no duplicate origin gate');
console.log('gate order ok');
