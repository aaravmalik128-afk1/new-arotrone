// A challenge on the page is a stop sign, not a puzzle. This module only does four things: notice that a
// challenge is on screen from the page's own structure, write down where the run stopped, put the live
// view in front of him, and wait until the challenge is gone before the run continues.
//
// What it never does: click a widget, tick a box, read a picture, call a solver, or drive the page while
// he is using it. There is no image reading here and no vision model. That is deliberate: `captcha.js`
// in this repo contains automated solving and is left exactly as it is; nothing in this file imports it
// and nothing in this path calls it.
//
//   const c = await challengeOnPage(page);           // {kind, selector, box, url, title} or null
//   const r = await pauseForHuman(page, { step, last, out });   // blocks until he clears it or the wait ends
//   if (r.resumed) continueFrom(resumeNote(r.checkpoint)) else stopAndTellHim(r.reason);
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { liveViewUrl } from './cdp.mjs';

// Structure only: the containers, iframes and field names the widgets ship. No text of a challenge is
// ever read, so a page that merely talks about captchas does not trip this.
export const MARKERS = {
  turnstile: {
    selectors: ['iframe[src*="challenges.cloudflare.com"]', '.cf-turnstile', '[data-sitekey][class*="turnstile"]', 'div[class*="cf-turnstile"]'],
    html: /cf-turnstile|challenges\.cloudflare\.com\/turnstile|turnstile\.widget/i,
  },
  recaptcha: {
    selectors: ['iframe[src*="recaptcha"]', '.g-recaptcha', '[data-sitekey][class*="g-recaptcha"]', 'textarea#g-recaptcha-response'],
    html: /g-recaptcha|recaptcha\/api2|google\.com\/recaptcha|grecaptcha\.render/i,
  },
  hcaptcha: {
    selectors: ['iframe[src*="hcaptcha.com"]', '.h-captcha', '[data-hcaptcha-sitekey]', 'textarea[name="h-captcha-response"]'],
    html: /h-captcha|hcaptcha\.com\/1\/api\.js|data-hcaptcha/i,
  },
  funcaptcha: {
    selectors: ['iframe[src*="arkoselabs"]', 'iframe[src*="funcaptcha"]', '#arkose', '#FunCaptcha'],
    html: /arkoselabs|funcaptcha|arkose/i,
  },
  // A picture is only a challenge when it is part of something you answer: inside a form, or next to
  // the field that takes the answer. An article *about* captchas has pictures with "captcha" in the src
  // and is not a challenge, so these two kinds need that cue before they count.
  image_grid: {
    selectors: ['img[src*="captcha"]', 'img[id*="captcha"]', 'img[alt*="captcha" i]', '#captcha img', '.captcha img', 'input[name*="captcha" i]', 'textarea[name*="captcha" i]'],
    html: /select all (the )?(images|tiles|squares)|click each (image|tile)|image challenge/i,
    interactive: true,
  },
  unknown: {
    selectors: ['[id*="captcha"]', '[class*="captcha"]', 'iframe[src*="captcha"]', 'input[name*="captcha" i]', 'textarea[name*="captcha" i]'],
    // the word in an attribute, not in prose: an article that talks about captchas has no element whose
    // id, class, name, src or alt says captcha
    html: /<[a-z][^>]*\b(?:id|class|name|src|alt)\s*=\s*["'][^"']*captcha[^"']*["']/i,
    interactive: true,
  },
};

const ORDER = ['turnstile', 'recaptcha', 'hcaptcha', 'funcaptcha', 'image_grid', 'unknown'];

// detectChallenge(html) -> {kind, markers:[...], evidence:[...]} or null. Pure: markup in, verdict out.
export function detectChallenge(html) {
  const s = String(html || '');
  if (!s) return null;
  const markers = [];
  for (const kind of ORDER) {
    const m = MARKERS[kind];
    const hit = m.html.exec(s);
    if (hit) markers.push({ kind, matched: String(hit[0]).slice(0, 80) });
  }
  if (!markers.length) return null;
  // the first kind in ORDER that matched is the one named; the rest stay as evidence
  return { kind: markers[0].kind, markers, evidence: markers.map((m) => m.matched) };
}

// challengeOnPage(page) -> the challenge that is on the page right now, or null.
// A container that is deliberately hidden (display:none, visibility:hidden, opacity 0) does not count: a
// site can keep a widget in the markup without it being in play. A container that is present and not
// hidden does count even before its script has laid it out (a fresh .cf-turnstile div has no size yet),
// because that is the moment the run has to stop and let a person look at the page.
export async function challengeOnPage(page) {
  if (!page || typeof page.evaluate !== 'function') return null;
  const specs = {};
  for (const kind of ORDER) specs[kind] = { selectors: MARKERS[kind].selectors, interactive: !!MARKERS[kind].interactive };
  let found = null;
  try {
    found = await page.evaluate((s) => {
      const present = (el) => {
        try {
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) <= 0.05) return false;
          if (el.closest('[hidden],[aria-hidden="true"]')) return false;
          return true;
        } catch { return false; }
      };
      const interactive = (el) => {
        try {
          if (el.matches('input,textarea,select,iframe')) return true;
          if (el.querySelector('input,textarea,select,iframe')) return true;
          return !!el.closest('form');
        } catch { return false; }
      };
      for (const kind of Object.keys(s)) {
        for (const sel of s[kind].selectors) {
          const el = document.querySelector(sel);
          if (!el || !present(el)) continue;
          if (s[kind].interactive && !interactive(el)) continue;
          const r = el.getBoundingClientRect();
          const box = { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
          return { kind, selector: sel, box, laidOut: box.width > 4 && box.height > 4 };
        }
      }
      return null;
    }, specs);
  } catch { return null; }
  if (!found) return null;
  let url = '', title = '', frames = [];
  try { url = page.url(); } catch { /* page gone */ }
  try { title = await page.title(); } catch { /* page gone */ }
  try { frames = await page.evaluate(() => [...document.querySelectorAll('iframe')].map((f) => String(f.src || '(no src)').slice(0, 160))); } catch { /* page gone */ }
  return { ...found, url, title, frames };
}

const dataRoot = (dir) => dir || process.env.HUB_DATA || path.join(process.cwd(), 'data');
const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function writeCheckpoint(dir, cp) {
  const file = path.join(dir, 'checkpoints', cp.id + '.json');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(cp, null, 2));
    return file;
  } catch { return ''; }
}

async function evidenceShot(page, dir, id) {
  const file = path.join(dir, 'challenges', id + '.png');
  try {
    const { shotPage } = await import('./ocr.mjs');
    const buf = await shotPage(page, { timeoutMs: 12000 });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, buf);
    return { file, bytes: buf.length };
  } catch (e) {
    return { file: '', reason: String(e.message || e).slice(0, 120) };
  }
}

// pauseForHuman: stop the run here, hand him the live view, wait for the challenge to go, come back.
//
// The checkpoint is written in the same shape the hub's job checkpoints use (step, last, out) so the
// existing resume path can pick it up, plus what this stop is about: the kind, the page it happened on,
// the screenshot, and the live view link.
//
// While this is waiting the caller must not send other browser commands at that page: he is using it.
export async function pauseForHuman(page, opts = {}) {
  const {
    step = 0, last = '', out = '',
    timeoutMs = 15 * 60 * 1000, pollMs = 2000,
    dataDir = dataRoot(), onPause = null, onResume = null, log = console.log,
  } = opts;

  const dir = dataRoot(dataDir);
  const found = opts.challenge || await challengeOnPage(page);
  if (!found) return { resumed: true, kind: null, waitedS: 0, note: 'no challenge was on the page, nothing to wait for', checkpoint: null };

  const id = 'challenge-' + stamp() + '-' + crypto.randomBytes(3).toString('hex');
  const liveUrl = opts.liveUrl || liveViewUrl();
  const shot = await evidenceShot(page, dir, id);
  const t0 = Date.now();

  const checkpoint = {
    id,
    at: new Date().toISOString(),
    paused: true,
    reason: 'challenge on the page: ' + found.kind,
    // the fields the hub's resume note reads
    step, last: String(last || '').slice(0, 400), out: String(out || '').slice(0, 400),
    // and the evidence for this stop
    kind: found.kind,
    selector: found.selector,
    url: found.url || '',
    title: found.title || '',
    frames: found.frames || [],
    screenshot: shot.file || '',
    liveUrl,
  };
  const file = writeCheckpoint(dir, checkpoint);
  checkpoint.file = file;

  const pause = { kind: found.kind, url: checkpoint.url, title: checkpoint.title, liveUrl, screenshot: shot.file, checkpoint: checkpoint.file, waitSeconds: Math.round(timeoutMs / 1000) };
  if (typeof onPause === 'function') { try { await onPause(pause); } catch (e) { log('pause handler failed: ' + String(e.message || e).slice(0, 120)); } }
  else log('challenge (' + found.kind + ') on ' + (checkpoint.url || 'the page') + ' - stopped. Live view: ' + liveUrl);

  let polls = 0;
  let finalUrl = checkpoint.url;
  while (Date.now() - t0 < timeoutMs) {
    await sleep(Math.max(250, pollMs));
    polls++;
    const now = await challengeOnPage(page);
    if (now) { finalUrl = now.url || finalUrl; continue; }
    const waitedS = Math.round((Date.now() - t0) / 100) / 10;
    const done = { ...checkpoint, paused: false, resumed: true, clearedAt: new Date().toISOString(), waitedS, polls, finalUrl };
    writeCheckpoint(dir, done);
    if (typeof onResume === 'function') { try { await onResume(done); } catch (e) { log('resume handler failed: ' + String(e.message || e).slice(0, 120)); } }
    return { resumed: true, kind: found.kind, waitedS, polls, url: checkpoint.url, finalUrl, screenshot: shot.file, liveUrl, checkpoint: done };
  }

  const waitedS = Math.round((Date.now() - t0) / 100) / 10;
  const still = { ...checkpoint, polls, waitedS };
  writeCheckpoint(dir, still);
  const reason = 'the ' + found.kind + ' challenge was still on the page after ' + Math.round(timeoutMs / 1000) + 's, so the run stays parked at ' + (checkpoint.file || 'its checkpoint');
  return { resumed: false, kind: found.kind, waitedS, polls, url: checkpoint.url, finalUrl, screenshot: shot.file, liveUrl, checkpoint: still, reason };
}

// The words the loop gets on the way back in, in the shape the hub's own resume note uses: what it had
// done, and that the page moved on because he cleared it, so it should read the page again.
export function resumeNote(cp) {
  const c = cp || {};
  return '[resume] This run was parked at step ' + (c.step || 0) + ' because the page showed a ' + (c.kind || 'unknown') + ' challenge. '
    + 'The last action was: ' + String(c.last || '(not recorded)').slice(0, 200) + ' and it returned: ' + String(c.out || '(not recorded)').slice(0, 300) + '. '
    + 'He cleared the challenge himself in the live view (' + (c.liveUrl || 'live view') + ') and the page is now ' + (c.finalUrl || c.url || 'the same page') + '. '
    + 'Continue the SAME task from there: read the page again first, and do not repeat work that already succeeded.';
}

export function describePause(r) {
  if (!r) return 'challenge: no result';
  if (r.kind == null) return 'challenge: none on the page';
  if (r.resumed) return 'challenge (' + r.kind + ') cleared by hand after ' + r.waitedS + 's; resuming from the checkpoint';
  return 'challenge (' + r.kind + ') still there after ' + r.waitedS + 's; run parked (' + (r.checkpoint && r.checkpoint.file ? r.checkpoint.file : 'no checkpoint file') + ')';
}

// ---- command line: what the loop would see, without the loop ----
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const has = (n) => process.argv.includes('--' + n);
  const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : d; };
  if (has('detect')) {
    // structural check on a saved page or a string, no browser needed
    const file = arg('file', '');
    const html = file ? fs.readFileSync(file, 'utf8') : arg('html', '');
    const r = detectChallenge(html);
    console.log(r ? JSON.stringify(r) : 'no challenge in that markup');
    process.exit(r ? 0 : 1);
  }
  const { withBrowser } = await import('./cdp.mjs');
  const wait = Number(arg('wait', 900)) * 1000;
  const out = await withBrowser(async (browser, page) => {
    const now = await challengeOnPage(page);
    if (!now) return { resumed: true, kind: null, note: 'no challenge on the page right now', url: page.url() };
    return pauseForHuman(page, { step: Number(arg('step', 0)), timeoutMs: wait, onPause: (p) => console.log('PAUSED: ' + p.kind + ' on ' + p.url + '\nLIVE VIEW: ' + p.liveUrl + '\nwaiting up to ' + p.waitSeconds + 's for him to clear it') });
  }).catch((e) => ({ resumed: false, reason: String(e.message || e) }));
  console.log(JSON.stringify({ resumed: out.resumed, kind: out.kind, waitedS: out.waitedS, url: out.url, finalUrl: out.finalUrl, checkpoint: out.checkpoint && out.checkpoint.file, reason: out.reason, note: out.note }, null, 2));
  process.exit(out.resumed ? 0 : 1);
}
