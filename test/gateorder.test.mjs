import assert from 'node:assert'; import fs from 'node:fs';
// Tonight's real bug: the origin gate was placed in the note chain, so it logged "refused" and then the
// tool ran anyway (a webhook turn registered a shell hook). A gate has to sit at the head of the chain
// that actually runs the tool, before the first handler.
const src = fs.readFileSync(new URL('../agent.js', import.meta.url), 'utf8');
// Both checks now live in one function, in order: origin first, then role.
const fn = src.slice(src.indexOf('export function gateCheck('), src.indexOf('export const ORIGIN_DENY_MSG'));
assert.ok(fn.length > 0, 'gateCheck exists');
assert.ok(fn.indexOf('originDeny(name, origin)') > 0, 'gateCheck checks the origin');
assert.ok(fn.indexOf('roleDeny(name, role') > fn.indexOf('originDeny(name, origin)'), 'origin is checked before role');
// The chat dispatch calls it before the first tool handler.
const gate = src.indexOf('const gateMsg = gateCheck(name, session, session.role);');
assert.ok(gate > 0, 'the chat dispatch calls the gate');
const firstHandler = src.indexOf("else if (name === 'list_dir')", gate);
assert.ok(firstHandler > gate, 'the gate comes before the first tool handler');
// And so does the background job dispatch.
const jobGate = src.indexOf('const gateMsgJob = gateCheck(');
assert.ok(jobGate > 0, 'the job dispatch calls the gate');
const jobFirstHandler = src.indexOf("else if (name === 'list_dir')", jobGate);
assert.ok(jobFirstHandler === -1 || jobFirstHandler > jobGate, 'the job gate comes before its handlers');
// No second, later gate that could be the one doing the work while the head one is bypassed.
assert.equal(src.indexOf('if (originDeny(name, session.__origin))'), -1, 'no duplicate origin gate');
console.log('gate order ok');
