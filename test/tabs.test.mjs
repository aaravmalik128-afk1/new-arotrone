// Multi-tab and page file-upload logic, driven against stand-in pages so the guards are proven without
// launching a browser. The real Chromium path is the same code with a real page object.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { tabTool, uploadToPage } from '../browser.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-work-'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tabs-data-'));
process.env.HUB_WORK = root;
process.env.HUB_DATA = tmp;
process.env.HUB_PW = path.join(tmp, 'pw');

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);
const fakePage = (url) => ({ url: () => url, closed: false, async close() { this.closed = true; } });
const main = fakePage('https://start.example/');
const S = { sid: 't', engine: 'chromium', page: main, url: 'https://start.example/', tabs: new Map() };
const ctx = { S, newPage: async () => fakePage('about:blank') };

// 1. nothing open yet
assert.match(await tabTool({ action: 'list' }, ctx), /no extra tabs/);
ok('list on a fresh session says there are no extra tabs');

// 2. a new tab becomes the active one and shows in the list
const made = await tabTool({ action: 'new', name: 'inbox' }, ctx);
assert.match(made, /opened tab inbox/);
assert.equal(S.tabs.size, 1);
assert.equal(S.page, S.tabs.get('inbox'), 'the new tab must become the active page');
assert.match(await tabTool({ action: 'list' }, ctx), /inbox \(active\)/);
ok('new tab is opened, becomes active and is listed as active');

// 3. two tabs cannot share a name
assert.match(await tabTool({ action: 'new', name: 'inbox' }, ctx), /already exists/);
assert.equal(S.tabs.size, 1);
ok('a duplicate tab name is refused and nothing is added');

// 4. a tab can only open an http(s) page, checked before any browser work
assert.match(await tabTool({ action: 'new', name: 'bad', url: 'file:///etc/passwd' }, ctx), /only http\(s\) urls/);
assert.equal(S.tabs.size, 1);
ok('a file:// url is refused before a page is created');

// 5. unknown actions are named back, not guessed at
assert.match(await tabTool({ action: 'detonate' }, ctx), /unknown action "detonate"/);
ok('an unknown action is refused by name');

// 6. switching moves the active page, and an unknown name is a clean error
assert.match(await tabTool({ action: 'switch', name: 'nope' }, ctx), /no tab called nope/);
await tabTool({ action: 'new', name: 'second' }, ctx);
assert.match(await tabTool({ action: 'switch', name: 'inbox' }, ctx), /switched to inbox/);
assert.equal(S.page, S.tabs.get('inbox'));
assert.equal(S.url, S.tabs.get('inbox').url());
ok('switch makes the named tab active and keeps the session url in step');

// 7. closing the active tab falls back to another one instead of leaving no page
const closed = await tabTool({ action: 'close', name: 'inbox' }, ctx);
assert.match(closed, /closed tab inbox/);
assert.equal(S.tabs.has('inbox'), false);
assert.equal(S.page, S.tabs.get('second'), 'closing the active tab must activate a surviving one');
ok('closing the active tab activates a surviving tab');

// 8. upload refuses anything outside the work dir
fs.writeFileSync(path.join(root, 'resume.txt'), 'hello');
const outside = await uploadToPage('t', { path: '../../../etc/passwd' }, { S });
assert.match(outside, /inside the work dir/);
ok('upload refuses a path outside the work dir');

// 9. upload refuses a file that is not there
assert.match(await uploadToPage('t', { path: 'nope.pdf' }, { S }), /no such file in the work dir/);
ok('upload refuses a missing file by name');

// 10. no matching input on the page is explained, not silently ignored
const noMatch = { ...S, page: { ...fakePage('https://x/'), $: async () => null } };
assert.match(await uploadToPage('t', { path: 'resume.txt' }, { S: noMatch }), /nothing on the page matches/);
ok('upload says which selector matched nothing');

// 11. the real attach path hands the absolute work-dir path to the file input
let given = '';
const withInput = { ...S, page: { ...fakePage('https://x/'), $: async () => ({ uploadFile: async (abs) => { given = abs; }, evaluate: async () => {} }) } };
const doneUp = await uploadToPage('t', { path: 'resume.txt' }, { S: withInput });
assert.match(doneUp, /attached resume\.txt/);
assert.equal(given, path.join(root, 'resume.txt'));
ok('upload hands the absolute work-dir path to the file input');

console.log('tabs: ' + n + ' checks passed');
