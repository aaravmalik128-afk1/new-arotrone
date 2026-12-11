// Captcha handling: notice one, give it a real chance to clear itself, read the answer if it does not,
// and if nothing works say exactly what stopped the flow instead of clicking into the dark.
// No bypass and no solving service: the answer is read from the page Arow already has open.
import { withChrome } from './browser.js';

const MARK = [
  ['turnstile', /cf-turnstile|challenges\.cloudflare\.com\/turnstile|turnstile\.widget/i],
  ['recaptcha', /g-recaptcha|recaptcha\/api2|www\.google\.com\/recaptcha|grecaptcha/i],
  ['hcaptcha', /h-captcha|hcaptcha\.com\/1\/api\.js|data-hcaptcha/i],
  ['funcaptcha', /funcaptcha|arkoselabs|arkose/i],
];

// What kind of check is on this page, from its markup alone. Pure, so it can be tested without a browser.
export function detectCaptcha(html) {
  const s = String(html || '');
  for (const [kind, re] of MARK) if (re.test(s)) return kind;
  if (/captcha/i.test(s)) {
    if (/select all|grid|tile|click each|image challenge/i.test(s)) return 'image_grid';
    if (/<img[^>]+(captcha|challenge)[^>]*>/i.test(s)) return 'text_image';
    return 'unknown';
  }
  return null;
}

const SEL = {
  turnstile: '.cf-turnstile, [data-sitekey][class*="turnstile"], iframe[src*="challenges.cloudflare.com"]',
  recaptcha: '.g-recaptcha, iframe[src*="recaptcha"], textarea#g-recaptcha-response',
  hcaptcha: '.h-captcha, iframe[src*="hcaptcha.com"]',
  funcaptcha: '#arkose, iframe[src*="arkoselabs"], iframe[src*="funcaptcha"]',
  image_grid: 'img[src*="captcha"], #captcha, .captcha, [id*="captcha"]',
  text_image: 'img[src*="captcha"], img[alt*="captcha" i], [id*="captcha"]',
  unknown: '[id*="captcha"], [class*="captcha"], iframe[src*="captcha"]',
};

// Live check on the page. Returns the kind still showing, or null when nothing is left on screen.
export async function pageCaptchaKind(page) {
  if (!page) return null;
  const found = await withChrome(() => page.evaluate((sels) => {
    const vis = (e) => { try { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 4 && r.height > 4 && cs.visibility !== 'hidden' && cs.display !== 'none'; } catch { return false; } };
    for (const kind of ['turnstile', 'recaptcha', 'hcaptcha', 'funcaptcha', 'image_grid', 'text_image']) {
      for (const sel of String(sels[kind] || '').split(',').map((x) => x.trim()).filter(Boolean)) {
        const el = document.querySelector(sel);
        if (el && vis(el)) return kind;
      }
    }
    return null;
  }, SEL)).catch(() => null);
  return found || null;
}

// Give the widget the time it needs to clear itself (Cloudflare and reCAPTCHA often do, with no click).
// Records how long it took, and when it did not, says so with the seconds it waited.
export async function waitClear(page, { kind, timeout_s = 25, poll_ms = 1500, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  if (!kind) kind = (await pageCaptchaKind(page)) || 'unknown';
  const limit = Math.max(1, Math.min(Number(timeout_s) || 25, 120));
  const t0 = Date.now(); let polls = 0;
  while (Date.now() - t0 < limit * 1000) {
    polls++;
    const left = await pageCaptchaKind(page);
    if (!left) return { cleared: true, kind, waited_s: Math.round((Date.now() - t0) / 100) / 10, polls };
    await sleep(Math.max(200, Number(poll_ms) || 1500));
  }
  return { cleared: false, kind, waited_s: limit, polls, reason: 'still present after ' + limit + 's' };
}

// Read the answer off the widget: the farm's tesseract first, a vision model second. Either way the text
// never comes from guessing; if both come back empty the caller gets null and has to give up by name.
export async function readAnswer(page, { kind = 'unknown', ocr, vision } = {}) {
  const sel = SEL[kind] || SEL.unknown;
  let el = null;
  try { el = await withChrome(() => page.$(sel)); } catch { el = null; }
  if (!el) return { text: '', via: '', reason: 'nothing on the page matches ' + sel };
  let buf = null;
  try { buf = await withChrome(() => el.screenshot({ type: 'png' })); } catch (e) { return { text: '', via: '', reason: 'could not screenshot the widget: ' + String(e.message || e).slice(0, 80) }; }
  if (!buf || !buf.length) return { text: '', via: '', reason: 'the widget screenshot came back empty' };
  if (typeof ocr === 'function') {
    try { const t = String((await ocr(buf)) || '').trim(); if (t) return { text: t, via: 'ocr', bytes: buf.length }; } catch { /* fall through to vision */ }
  }
  if (typeof vision === 'function') {
    try { const t = String((await vision(buf)) || '').trim(); if (t) return { text: t, via: 'vision', bytes: buf.length }; } catch { /* nothing left */ }
  }
  return { text: '', via: '', reason: 'neither the farm OCR nor the vision model returned text' };
}

// The whole thing in one call. status is 'none', 'clear', 'solved' or 'not read'.
export async function handle(page, opts = {}) {
  const kind = await pageCaptchaKind(page);
  if (!kind) return { status: 'none', kind: '', note: 'no captcha on the page' };
  const w = await waitClear(page, { kind, timeout_s: opts.timeout_s, poll_ms: opts.poll_ms });
  if (w.cleared) return { status: 'clear', kind, waited_s: w.waited_s, polls: w.polls, note: 'cleared itself after ' + w.waited_s + 's' };
  const a = await readAnswer(page, { kind, ocr: opts.ocr, vision: opts.vision });
  if (a.text) return { status: 'solved', kind, text: a.text, via: a.via, waited_s: w.waited_s, note: 'read with ' + a.via };
  return { status: 'not read', kind, waited_s: w.waited_s, reason: w.reason + '; ' + (a.reason || 'no answer could be read'), note: 'captcha not read (' + kind + ')' };
}

export function describe(r) {
  if (!r) return 'captcha: no result';
  if (r.status === 'none') return 'no captcha on the page';
  if (r.status === 'clear') return 'captcha (' + r.kind + ') cleared itself after ' + r.waited_s + 's';
  if (r.status === 'solved') return 'captcha (' + r.kind + ') read with ' + r.via + ' after ' + r.waited_s + 's: ' + String(r.text).slice(0, 40);
  return 'captcha not read (' + r.kind + '): ' + String(r.reason || '').slice(0, 160);
}

// Reading a widget through the free farm: the image goes into the work dir, the farm job gets it over a
// one-time signed link (farmTask mints and revokes that itself), and the text comes back from the run's
// own output file. If the farm refuses (no token, workflows not pushed yet), the reason is kept, not hidden.
export async function ocrWithFarm(buf, { root = process.env.HUB_WORK || process.cwd(), farm, name = 'captcha-widget.png' } = {}) {
  const fs = await import('node:fs'); const path = await import('node:path');
  if (!buf || !buf.length) return { text: '', reason: 'nothing to read: the widget image was empty' };
  if (typeof farm !== 'function') return { text: '', reason: 'no farm caller was given' };
  const rel = String(name).replace(/[^\w.-]/g, '_');
  const abs = path.join(root, rel);
  try { fs.mkdirSync(root, { recursive: true }); fs.writeFileSync(abs, buf); } catch (e) { return { text: '', reason: 'could not write the widget image: ' + String(e.message || e).slice(0, 80) }; }
  let out = '';
  try { out = String(await farm(root, { job: 'ocr', file: rel }) || ''); } catch (e) { return { text: '', reason: 'farm OCR failed: ' + String(e.message || e).slice(0, 120) }; }
  if (/^unavailable:/.test(out)) return { text: '', reason: 'farm OCR ' + out.replace(/^unavailable:\s*/, '').slice(0, 160) };
  if (/^error:/.test(out)) return { text: '', reason: 'farm OCR ' + out.slice(7, 180) };
  const at = out.indexOf('Files in ');
  if (at < 0) return { text: '', reason: 'farm OCR finished but said nothing about where its output went' };
  const tail = out.slice(at + 9);
  const cut = tail.indexOf(':');
  const dir = (cut >= 0 ? tail.slice(0, cut) : tail).trim().replace(/[.,]$/, '');
  const files = (cut >= 0 ? tail.slice(cut + 1) : '').split(',').map((x) => x.trim()).filter(Boolean);
  const pick = files.find((f) => /\.txt$/i.test(f)) || files[0];
  if (!pick) return { text: '', reason: 'farm OCR finished with no output file' };
  try {
    const txt = fs.readFileSync(path.join(dir, pick), 'utf8').trim();
    return txt ? { text: txt, reason: '' } : { text: '', reason: 'farm OCR output was empty' };
  } catch (e) { return { text: '', reason: 'could not read the farm OCR output: ' + String(e.message || e).slice(0, 80) }; }
}

// The second reader: the vision model Arow already has, asked for the characters only.
export async function ocrWithVision(buf, { describe } = {}) {
  if (!buf || !buf.length) return { text: '', reason: 'nothing to read: the widget image was empty' };
  if (typeof describe !== 'function') return { text: '', reason: 'no vision model is available here' };
  try {
    const t = String(await describe(buf, 'image/png', 'Read the characters in this captcha image. Reply with the characters only, no words.') || '').trim();
    if (!t) return { text: '', reason: 'the vision model returned nothing' };
    const clean = t.replace(/[^A-Za-z0-9]/g, '');
    if (!clean || clean.length > 12) return { text: '', reason: 'the vision model did not answer with captcha characters' };
    return { text: clean, reason: '' };
  } catch (e) { return { text: '', reason: 'the vision model failed: ' + String(e.message || e).slice(0, 120) }; }
}
