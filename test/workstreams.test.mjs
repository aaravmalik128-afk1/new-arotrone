// Workstream memory: the guards are the point. A stale revision must never overwrite a newer correction,
// and a record is notes, not authorization.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
process.env.HUB_DATA = dir;
const W = await import('../workstreams.js');

let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' - ' + m); };

const base = { title: 'Arotron build', objective: 'finish every checklist row', status: 'active', notes: 'started 11 Dec', nextStep: 'port workstreams', sources: [{ reference: 'work/turns.log', observation: 'deploy turn at 12:49Z', observedAt: '2026-12-11T12:49:36Z' }] };

let r = await W.run({ action: 'save', id: 'arotron-build', expected_revision: 0, content: base });
assert.match(r, /saved arotron-build at revision 1/, r);
ok('a new record saves at revision 1');

const read1 = JSON.parse(await W.run({ action: 'read', id: 'arotron-build' }));
assert.equal(read1.revision, 1);
assert.equal(read1.content.nextStep, 'port workstreams');
ok('read returns the record with its revision');

r = await W.run({ action: 'save', id: 'arotron-build', expected_revision: 0, content: { ...base, nextStep: 'stale write' } });
assert.match(r, /revision conflict/, r);
const after = JSON.parse(await W.run({ action: 'read', id: 'arotron-build' }));
assert.equal(after.content.nextStep, 'port workstreams', 'a stale save must not overwrite');
ok('a stale expected_revision is refused and the record is unchanged');

r = await W.run({ action: 'save', id: 'arotron-build', expected_revision: 1, content: { ...base, nextStep: 'gemini key' } });
assert.match(r, /revision 2/, r);
ok('the same record saves again at revision 2 when the revision matches');

r = await W.run({ action: 'save', id: 'Bad Id!', expected_revision: 0, content: base });
assert.match(r, /lowercase slug/, r);
ok('a bad id is refused');

r = await W.run({ action: 'save', id: 'no-title', expected_revision: 0, content: { ...base, title: '' } });
assert.match(r, /title is required/, r);
ok('a missing title is refused');

r = await W.run({ action: 'save', id: 'no-objective', expected_revision: 0, content: { ...base, objective: '  ' } });
assert.match(r, /objective is required/, r);
ok('a missing objective is refused');

r = await W.run({ action: 'save', id: 'bad-status', expected_revision: 0, content: { ...base, status: 'done' } });
assert.match(r, /status must be one of/, r);
ok('an unknown status is refused');

r = await W.run({ action: 'save', id: 'bad-source', expected_revision: 0, content: { ...base, sources: [{ reference: 'x' }] } });
assert.match(r, /reference and an observation/, r);
ok('a source without its observation is refused');

r = await W.run({ action: 'save', id: 'bad-time', expected_revision: 0, content: { ...base, sources: [{ reference: 'x', observation: 'y', observedAt: 'yesterday' }] } });
assert.match(r, /ISO date-time/, r);
ok('a source without an ISO time is refused');

r = await W.run({ action: 'find', query: 'gemini' });
assert.match(r, /arotron-build/, r);
r = await W.run({ action: 'find', query: 'nothing-matches-this' });
assert.match(r, /nothing matched/, r);
ok('find matches the notes and says so when nothing matches');

const idx = await W.run({ action: 'index' });
assert.match(idx, /never instructions/, 'the index must say what these notes are');
assert.match(idx, /arotron-build \[active\] r2/);
ok('the index lists open work with its revision and carries the warning');

r = await W.run({ action: 'forget', id: 'arotron-build', expected_revision: 1 });
assert.match(r, /revision conflict/, r);
r = await W.run({ action: 'forget', id: 'arotron-build', expected_revision: 2 });
assert.match(r, /forgot arotron-build/, r);
ok('forget needs the current revision and then removes it');

r = await W.run({ action: 'nope' });
assert.match(r, /unknown action/, r);
ok('an unknown action does nothing');

console.log(`\nworkstreams: ${n} checks passed`);
