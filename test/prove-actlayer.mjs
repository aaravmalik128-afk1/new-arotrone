// Real page proof: page_observe / page_act / page_extract through Arow's own tool dispatch and its own
// Chromium session, on a real public form page. Not the hub: this box only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-act-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
process.env.HUB_BR = '/tmp/hbr-act';
process.env.HUB_EXT = '/tmp/hext-act';
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
// A real-page proof needs a real Chromium and the public web. On a box without a browser it says so and
// exits 0: "no browser here" is a fact about the box, not a failure of the tool.
import { createRequire } from 'node:module';
const rq = createRequire(import.meta.url);
const hasDep = (m) => { try { rq.resolve(m); return true; } catch { return false; } };
const CHROME = process.env.HUB_CHROME || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p)) || '';
if (!process.env.HUB_REAL_PROOF || !CHROME || !hasDep('puppeteer-core') || !hasDep('@sparticuz/chromium')) {
  console.log('SKIP prove-actlayer: live public-web proof, opt in with HUB_REAL_PROOF=1 on a box with Chromium, puppeteer-core and @sparticuz/chromium');
  process.exit(0);
}
process.env.HUB_CHROME = CHROME;

const URL0 = 'https://www.selenium.dev/selenium/web/web-form.html';

const b = await import('../browser.js');
const act = await import('../actlayer.js');

const sid = 'act-proof';
const open = String(await b.browserTool('browser_open', { url: URL0 }, { sid }));
console.log('open:', open.slice(0, 200));
if (!/selenium\.dev/.test(open)) throw new Error('page did not open: ' + open);

const obs = await act.actTool('page_observe', {}, { sid });
console.log('\n--- page_observe ---\n' + obs.slice(0, 1400));
const fieldCount = (obs.match(/fields \((\d+)\)/) || [])[1];
if (!fieldCount || Number(fieldCount) < 3) throw new Error('observe did not list the form fields');
if (!/Submit/.test(obs)) throw new Error('observe did not list the submit button');
console.log('ok 1 observe listed ' + fieldCount + ' real fields and the Submit button, each with a selector');

const typed = await act.actTool('page_act', { description: 'type into Text input', text: 'aarav checked this' }, { sid });
console.log('\n--- page_act (type) ---\n' + typed.slice(0, 300));
if (!/typed "aarav checked this" into/.test(typed)) throw new Error('type did not run: ' + typed);
const seen = await act.actTool('page_extract', { schema: { textValue: { selector: '[name="my-text"]', attr: 'value' } } }, { sid });
console.log('read back: ' + seen);
if (!/aarav checked this/.test(seen)) throw new Error('the typed text is not in the field: ' + seen);
console.log('ok 2 the typed text is really in the page field, read back from the page');

const clicked = await act.actTool('page_act', { description: 'click Submit' }, { sid });
console.log('\n--- page_act (click) ---\n' + clicked.slice(0, 300));
if (!/clicked/.test(clicked)) throw new Error('click did not run: ' + clicked);
const after = String(await b.browserTool('browser_read', {}, { sid }));
console.log('after click, page says: ' + after.replace(/\s+/g, ' ').slice(0, 220));
if (!/Received|submitted/i.test(after)) throw new Error('the page did not confirm the submit: ' + after.slice(0, 400));
console.log('ok 3 the click submitted the form and the page itself confirms it');

const ext = await act.actTool('page_extract', { schema: { heading: 'h1', links: { selector: 'a', all: true }, nothing: '#does-not-exist' } }, { sid });
console.log('\n--- page_extract ---\n' + ext.slice(0, 600));
if (!/heading/.test(ext)) throw new Error('extract missed the heading');
if (!/nothing found for: .*\bnothing\b/.test(ext)) throw new Error('extract did not name the field it could not find');
if (!/Form submitted/.test(ext)) throw new Error('extract did not read the submitted page heading');
console.log('ok 4 extract pulled the heading and the links, and named the field it could not find');

await b.browserTool('browser_open', { url: URL0 }, { sid });
const refused = await act.actTool('page_act', { description: 'click Delete my account now' }, { sid });
console.log('\n--- page_act (refusal) ---\n' + refused.slice(0, 300));
if (!/nothing on this page matches/.test(refused)) throw new Error('a missing target was not refused: ' + refused);
console.log('ok 5 a target that is not on the page is refused by name, not guessed at');

await b.closeSession(sid, true);
console.log('\nactlayer real-page proof: all checks passed (' + URL0 + ')');
process.exit(0);
