// Guards the failure that let a job report "saved" when nothing was written:
// remember from a background job must land in the hub session, and must never claim a save it did not get.
// It must pass on a clean box, so it points HUB_DATA at a temp dir before the hub modules load.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-remember-test-'));

const { rememberForJob } = await import('../agent.js');

const hub = { facts: ['an older fact'] };
const r1 = await rememberForJob(hub, { facts: [] }, 'Guard test fact one');
assert.equal(r1, 'saved');
assert.equal(hub.facts.length, 2);

const r2 = await rememberForJob(hub, { facts: [] }, 'Guard test fact one');
assert.equal(r2, 'saved');
assert.equal(hub.facts.length, 2);

const r3 = await rememberForJob(null, { facts: [] }, 'Guard test fact two');
assert.match(r3, /^not saved: this job has no hub session/);

const r4 = await rememberForJob({ facts: [] }, { facts: [] }, 'api_key: abc123');
assert.match(r4, /^not saved: that text looks like a secret/);

const r5 = await rememberForJob(hub, { facts: [] }, '   ');
assert.match(r5, /^not saved: no fact given/);

console.log('remember guard tests: 5 checks pass');
