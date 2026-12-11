// The result-verification layer: a claim is not a result until something proves it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classify, fileClaim, checkFile, checkMessage, checkFlow, verifyToolResult,
  noteUnproven, takeUnproven, peekUnproven, annotate, guardSummary,
} from '../verify.js';

let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-'));

// 1-3: what kind of claim a tool makes
assert.equal(classify('write_file'), 'file'); ok('a file writer is a file claim');
assert.equal(classify('browser_flow'), 'flow'); ok('a flow is a flow claim');
assert.equal(classify('read_file'), null); ok('a read makes no claim, so nothing to prove');

// 4-7: a file claim has to be on disk with bytes in it
fs.writeFileSync(path.join(root, 'real.txt'), 'hello');
assert.equal(fileClaim('saved as real.txt (12 bytes)'), 'real.txt'); ok('the file named in the result is found');
assert.equal(checkFile('saved as real.txt', root).ok, true); ok('a file that is there proves the claim');
assert.equal(checkFile('saved as ghost.txt', root).ok, false); ok('a file that is not there is unproven');
fs.writeFileSync(path.join(root, 'empty.txt'), '');
assert.match(checkFile('wrote empty.txt', root).reason, /0 bytes/); ok('an empty file does not prove a write');
assert.equal(checkFile('nothing was written', root), null); ok('no file named means no claim to check');

// 8-10: a message claim needs the provider's own record
assert.equal(checkMessage('sent, message_id: 4412').ok, true); ok('a provider message id proves the send');
assert.equal(checkMessage('message sent to the group').ok, false); ok('"sent" with no provider record is unproven');
assert.equal(checkMessage('error: chat not found').ok, false); ok('a send that errored is never proven');

// 11-14: a flow that reads like success needs the page to confirm it
assert.equal(checkFlow('error: flow stopped at step 2').ok, false); ok('a stopped flow is a failure, not a claim');
assert.equal(checkFlow('status 200\nYour account has been created. Welcome, Aarav.').ok, true); ok('a page that confirms the account proves it');
const guess = checkFlow('status 200\nAccount created\nEmail\nPassword');
assert.equal(guess.ok, false); assert.match(guess.reason, /no confirmation/); ok('a form page with no confirmation does not prove a signup');
assert.equal(checkFlow('status 200\nLinux - Wikipedia\nKernel\nHistory'), null); ok('a page with no claim word makes no claim');

// 15-16: the wrapper only speaks when there is a claim
const fileOut = 'saved as real.txt';
const v1 = await verifyToolResult('write_file', { path: 'real.txt' }, fileOut, { root });
assert.equal(v1.ok, true); ok('the wrapper checks a file write');
const v2 = await verifyToolResult('read_file', {}, 'file contents', { root });
assert.equal(v2, null); ok('the wrapper stays quiet for a read');

// 17-20: the flag travels, and it stops a false "done"
noteUnproven('k:job9', 'write_file: the result says out.json but there is no such file on disk');
noteUnproven('k:job9', 'send_message: no provider record came back');
assert.equal(peekUnproven('k:job9').length, 2); ok('unproven claims are collected per run');
const g = guardSummary('Kaam ho gaya, file bhi save ho gayi.', takeUnproven('k:job9'));
assert.equal(g.flagged, true);
assert.match(g.summary, /Not proven, so not reported as done/);
assert.match(g.summary, /there is no such file/); ok('a summary that claims the work is amended with what is not proven');
assert.equal(takeUnproven('k:job9').length, 0); ok('taking the flag clears it, so the next run starts clean');
const clean = guardSummary('Done: out.json saved.', []);
assert.equal(clean.flagged, false); assert.equal(clean.summary, 'Done: out.json saved.'); ok('a summary with nothing unproven is left alone');

// 21: the model sees the doubt attached to the tool result itself
const ann = annotate('saved as ghost.txt', { ok: false, reason: 'the result says ghost.txt but there is no such file on disk' });
assert.match(ann, /\[NOT PROVEN: /); assert.match(ann, /do not present this as done/); ok('the tool result carries the doubt into the model context');

console.log('\nverify: ' + n + ' checks passed');
