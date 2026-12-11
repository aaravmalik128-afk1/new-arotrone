// Captcha handling: detect, wait for a real clear, read the answer, and give up by name.
import assert from 'node:assert/strict';
import { detectCaptcha, pageCaptchaKind, waitClear, readAnswer, handle, describe, ocrWithFarm, ocrWithVision } from '../captcha.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };

// a fake page: `left` is how many polls still show a captcha before it clears
const fakePage = ({ left = 0, widget = true } = {}) => {
  let polls = 0;
  return {
    polls: () => polls,
    evaluate: async () => { polls++; return polls > left ? null : 'recaptcha'; },
    $: async () => (widget ? { screenshot: async () => Buffer.from('not-a-real-png') } : null),
  };
};
const noSleep = async () => {};

// 1-4: detection from markup
assert.equal(detectCaptcha('<div class="g-recaptcha" data-sitekey="x"></div>'), 'recaptcha'); ok('recaptcha markup');
assert.equal(detectCaptcha('<div class="cf-turnstile" data-sitekey="k"></div>'), 'turnstile'); ok('turnstile markup');
assert.equal(detectCaptcha('<iframe src="https://hcaptcha.com/1/api.js"></iframe>'), 'hcaptcha'); ok('hcaptcha markup');
assert.equal(detectCaptcha('<html><body><h1>Sign in</h1></body></html>'), null); ok('a normal page has no captcha');

// 5: live check reads the page, not the html string
const p = fakePage({ left: 1 });
assert.equal(await pageCaptchaKind(p), 'recaptcha'); ok('live check finds the widget');
assert.equal(await pageCaptchaKind(p), null); ok('live check sees it gone on the next poll');

// 6: waitClear records the clear instead of assuming it
const w = await waitClear(fakePage({ left: 2 }), { timeout_s: 10, poll_ms: 1, sleep: noSleep });
assert.equal(w.cleared, true); assert.equal(w.kind, 'recaptcha'); assert.ok(w.polls >= 2); ok('a widget that clears itself is recorded as cleared');

// 7: a widget that never clears stops at the timeout with the seconds it waited
const t0 = Date.now();
const stuck = await waitClear(fakePage({ left: 9999 }), { timeout_s: 1, poll_ms: 50 });
assert.equal(stuck.cleared, false); assert.match(stuck.reason, /still present after 1s/); assert.ok(Date.now() - t0 >= 900); ok('a stuck widget times out with a real wait');

// 8: the farm OCR is used first
const a1 = await readAnswer(fakePage(), { kind: 'recaptcha', ocr: async () => ' 7HK2P ', vision: async () => 'SHOULD-NOT-BE-USED' });
assert.equal(a1.text, '7HK2P'); assert.equal(a1.via, 'ocr'); ok('answer read through the farm OCR path');

// 9: vision is the fallback when OCR comes back empty
const a2 = await readAnswer(fakePage(), { kind: 'recaptcha', ocr: async () => '', vision: async () => 'Q9WZ' });
assert.equal(a2.text, 'Q9WZ'); assert.equal(a2.via, 'vision'); ok('vision used when OCR returns nothing');

// 10: both failing is a named give-up, not a guess
const a3 = await readAnswer(fakePage(), { kind: 'recaptcha', ocr: async () => '', vision: async () => '' });
assert.equal(a3.text, ''); assert.match(a3.reason, /neither the farm OCR nor the vision model/); ok('no answer is reported, never invented');

// 11: no widget to screenshot is named too
const a4 = await readAnswer(fakePage({ widget: false }), { kind: 'recaptcha', ocr: async () => 'x' });
assert.equal(a4.text, ''); assert.match(a4.reason, /nothing on the page matches/); ok('missing widget is named');

// 12-14: the whole handler
const none = await handle(fakePage({ left: 1 }), { timeout_s: 1, poll_ms: 1, sleep: noSleep });
assert.equal(none.status, 'clear'); ok('handler: a self-clearing captcha ends as clear');
const stuckAll = await handle(fakePage({ left: 9999 }), { timeout_s: 1, poll_ms: 50, ocr: async () => '', vision: async () => '' });
assert.equal(stuckAll.status, 'not read'); assert.match(describe(stuckAll), /captcha not read \(recaptcha\)/); ok('handler: give-up names the captcha, so a flow can report "captcha not read"');
const solved = await handle(fakePage({ left: 9999 }), { timeout_s: 1, poll_ms: 50, ocr: async () => 'AB12' });
assert.equal(solved.status, 'solved'); assert.equal(solved.via, 'ocr'); ok('handler: answer read and typed back');

// 15: a page with nothing on it
const noPage = { evaluate: async () => null, $: async () => null };
const nothing = await handle(noPage, { timeout_s: 1, poll_ms: 1 });
assert.equal(nothing.status, 'none'); assert.equal(describe(nothing), 'no captcha on the page'); ok('handler: a clean page says so');


// 17: the farm path: the widget image goes out through the farm and the text comes back from its output file
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cap-'));
const farmOk = async (r, args) => { const d = path.join(r, 'farm-ocr1'); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'out.txt'), '  7HK2P \n'); return 'farm ocr finished on a free runner. Files in ' + d + ': out.txt'; };
const f1 = await ocrWithFarm(Buffer.from('png-bytes'), { root, farm: farmOk });
assert.equal(f1.text, '7HK2P'); assert.equal(f1.reason, ''); ok('farm OCR reads the run output file');
assert.ok(fs.existsSync(path.join(root, 'captcha-widget.png'))); ok('the widget image was written into the work dir for the farm');

// 18: a farm that refuses says why, and that reason is kept
const f2 = await ocrWithFarm(Buffer.from('png-bytes'), { root, farm: async () => 'unavailable: no GitHub token for the farm is loaded, so no free runner can be used right now.' });
assert.equal(f2.text, ''); assert.match(f2.reason, /no GitHub token/); ok('farm refusal is kept as the reason, not hidden');

// 19: a farm job error is kept too
const f3 = await ocrWithFarm(Buffer.from('png-bytes'), { root, farm: async () => 'error: unknown farm job "ocr"' });
assert.equal(f3.text, ''); assert.match(f3.reason, /unknown farm job/); ok('farm error is kept as the reason');

// 20: nothing to read is named
const f4 = await ocrWithFarm(Buffer.alloc(0), { root, farm: farmOk });
assert.equal(f4.text, ''); assert.match(f4.reason, /widget image was empty/); ok('an empty widget image is named');

// 21-23: the vision reader
const v1 = await ocrWithVision(Buffer.from('x'), { describe: async () => ' 7HK2 ' });
assert.equal(v1.text, '7HK2'); ok('vision reader keeps only the characters');
const v2 = await ocrWithVision(Buffer.from('x'), { describe: async () => 'I am sorry, I cannot read this image.' });
assert.equal(v2.text, ''); assert.match(v2.reason, /did not answer with captcha characters/); ok('a vision answer that is prose is refused');
const v3 = await ocrWithVision(Buffer.from('x'), {});
assert.equal(v3.text, ''); assert.match(v3.reason, /no vision model is available/); ok('no vision model is named');

console.log('\ncaptcha: ' + n + ' checks passed');
