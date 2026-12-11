// The accessibility read and the two new browser tools.
import assert from 'node:assert/strict';
import { a11yReport } from '../browser.js';
import { BROWSER_TOOLS } from '../browser.js';
let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };

const base = { url: 'https://x.test/', title: 'X', lang: 'en', images: 3, images_no_alt: 0, inputs_no_label: 0, buttons_no_text: 0, links_no_text: 0, headings: ['H1', 'H2', 'H2'], h1_count: 1, duplicate_ids: [] };
const clean = a11yReport(base);
assert.match(clean, /no problems found/); ok('a clean page reports no problems');

const noAlt = a11yReport({ ...base, images_no_alt: 2 });
assert.match(noAlt, /2 of 3 images have no alt text/); ok('missing alt text is counted');

const noLang = a11yReport({ ...base, lang: '' });
assert.match(noLang, /does not say which language/); ok('missing lang is named');

const noH1 = a11yReport({ ...base, h1_count: 0, headings: ['H2'] });
assert.match(noH1, /no h1 heading/); ok('missing h1 is named');

const twoH1 = a11yReport({ ...base, h1_count: 2 });
assert.match(twoH1, /2 h1 headings/); ok('two h1s are named');

const skipped = a11yReport({ ...base, headings: ['H1', 'H3'], h1_count: 1 });
assert.match(skipped, /heading levels skipped: H1 to H3/); ok('a skipped heading level is named');

const labels = a11yReport({ ...base, inputs_no_label: 4, buttons_no_text: 1, links_no_text: 2 });
assert.match(labels, /4 form fields have no label/);
assert.match(labels, /1 buttons have no text to read out/);
assert.match(labels, /2 links have no text to read out/); ok('unlabelled fields, empty buttons and empty links are counted');

const dupes = a11yReport({ ...base, duplicate_ids: ['a', 'b'] });
assert.match(dupes, /duplicate ids: a, b/); ok('duplicate ids are named');

assert.equal(a11yReport(null), 'error: no page data to audit'); ok('no data is an error, not a fake pass');

const names = (BROWSER_TOOLS || []).map((t) => (t.function ? t.function.name : t.name));
assert.ok(names.includes('browser_a11y')); ok('browser_a11y is a registered tool');
assert.ok(names.includes('browser_captcha')); ok('browser_captcha is a registered tool');
console.log('\na11y: ' + n + ' checks passed');
