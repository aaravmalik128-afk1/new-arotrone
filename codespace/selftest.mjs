// Checks the whole Codespace browser stack from inside the Codespace, one line per part, and exits
// non-zero when something is wrong. Run it after the container starts, and again after any change:
//
//   node codespace/selftest.mjs            human lines, PASS/FAIL
//   node codespace/selftest.mjs --json     one JSON object
//
// What it proves here and now: the display exists, VNC is on it, noVNC serves the page and completes the
// RFB handshake, Chrome answers on CDP, tesseract reads a rendered page, the DOM monitor reports
// navigation, and a challenge in the page structure stops a run and lets it go when it is cleared.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';

const asJson = process.argv.includes('--json');
const results = [];
const say = (m) => { if (!asJson) console.log(m); };
const check = async (name, fn) => {
  const t0 = Date.now();
  try {
    const detail = await fn();
    results.push({ name, ok: true, ms: Date.now() - t0, detail: detail === undefined ? '' : detail });
    say('PASS ' + name + (detail ? ' - ' + detail : ''));
  } catch (e) {
    results.push({ name, ok: false, ms: Date.now() - t0, detail: String((e && e.message) || e).slice(0, 300) });
    say('FAIL ' + name + ' - ' + String((e && e.message) || e).slice(0, 300));
  }
};

const portOpen = (port, host = '127.0.0.1', ms = 1500) => new Promise((resolve) => {
  const s = net.connect({ port, host });
  const done = (v) => { try { s.destroy(); } catch { /* closed */ } resolve(v); };
  s.setTimeout(ms, () => done(false));
  s.once('connect', () => done(true));
  s.once('error', () => done(false));
});

const DISP = process.env.DISPLAY || ':1';
const DISPNUM = String(DISP).replace(/^:/, '').split('.')[0];
const LIVE_PORT = Number(process.env.HUB_LIVE_PORT || 6080);
const VNC_PORT = Number(process.env.HUB_VNC_PORT || 5900);
const CDP_PORT = Number(process.env.HUB_CDP_PORT || 9222);
const FIXTURE = 'data:text/html,' + encodeURIComponent('<!doctype html><title>codespace selftest</title><h1>CODESPACE OCR CHECK 12345</h1><p>tesseract should read this line too.</p>');
const CHALLENGE_FIXTURE = 'data:text/html,' + encodeURIComponent('<!doctype html><title>challenge fixture</title><h1>a page with a widget</h1><div class="cf-turnstile" data-sitekey="test-only"></div><p>this page is only structure</p>');

say('codespace browser self-test');
say('display ' + DISP + ', live view port ' + LIVE_PORT + ', vnc port ' + VNC_PORT + ', devtools port ' + CDP_PORT);
say('');

await check('node 20 or newer', async () => {
  const major = Number(process.versions.node.split('.')[0]);
  if (major < 20) throw new Error('node ' + process.versions.node + ' is too old');
  return 'node ' + process.versions.node;
});

await check('virtual display is up', async () => {
  const sock = '/tmp/.X11-unix/X' + DISPNUM;
  if (!fs.existsSync(sock)) throw new Error('no ' + sock + '; run: bash .devcontainer/start-stack.sh');
  return sock + ' present';
});

await check('chromium is installed', async () => {
  const bin = process.env.HUB_CHROME || ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((f) => fs.existsSync(f));
  if (!bin || !fs.existsSync(bin)) throw new Error('no chromium binary; run: bash scripts/codespace-bootstrap.sh');
  return bin;
});

await check('x11vnc listens on the display', async () => {
  if (!(await portOpen(VNC_PORT))) throw new Error('port ' + VNC_PORT + ' is closed');
  return 'port ' + VNC_PORT + ' open';
});

await check('noVNC serves its client page', async () => {
  const r = await fetch('http://127.0.0.1:' + LIVE_PORT + '/vnc.html', { signal: AbortSignal.timeout(5000) });
  const body = await r.text();
  if (!r.ok) throw new Error('/vnc.html answered ' + r.status);
  if (!/noVNC|vnc\.js|novnc/i.test(body)) throw new Error('/vnc.html did not look like the noVNC client');
  return r.status + ', ' + body.length + ' bytes';
});

await check('the live view completes the RFB handshake', async () => {
  const { WebSocket } = await import('ws');
  const greeting = await new Promise((resolve, reject) => {
    const ws = new WebSocket('ws://127.0.0.1:' + LIVE_PORT + '/websockify');
    const timer = setTimeout(() => { try { ws.terminate(); } catch { /* closed */ } reject(new Error('no RFB greeting in 6s')); }, 6000);
    ws.on('message', (d) => {
      const b = Buffer.from(d);
      // noVNC proxies the RFB protocol unchanged, so the first bytes are the version string
      if (b.slice(0, 3).toString() === 'RFB') { clearTimeout(timer); try { ws.close(); } catch { /* closed */ } resolve(b.slice(0, 12).toString().trim()); }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(new Error('websocket error: ' + String(e.message || e).slice(0, 120))); });
  });
  return 'greeting "' + greeting + '"';
});

await check('chrome answers on its devtools port', async () => {
  const r = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/version', { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('/json/version answered ' + r.status + '; start the browser: bash .devcontainer/start-stack.sh --chrome');
  const v = await r.json();
  return String(v.Browser || 'unknown build');
});

const { connect, pickPage } = await import('./cdp.mjs');
const { ocrPage } = await import('./ocr.mjs');
const { attachMonitor } = await import('./dommon.mjs');
const { challengeOnPage, pauseForHuman, resumeNote } = await import('./challenge.mjs');

let browser = null;
try { browser = await connect({ timeoutMs: 5000 }); } catch (e) { say('FAIL could not attach to chrome - ' + String(e.message || e).slice(0, 200)); }

if (browser) {
  const page = await pickPage(browser);

  await check('a page renders through the stack', async () => {
    await page.goto(FIXTURE, { waitUntil: 'load', timeout: 20000 });
    const title = await page.title();
    if (!/codespace selftest/.test(title)) throw new Error('title was "' + title + '"');
    return title;
  });

  await check('tesseract reads the rendered page', async () => {
    const r = await ocrPage(page, { psm: 6 });
    if (r.reason) throw new Error(r.reason);
    if (!/CODESPACE|12345/i.test(r.text)) throw new Error('OCR text did not contain the heading: "' + String(r.text).replace(/\n/g, ' | ').slice(0, 120) + '"');
    return r.chars + ' chars in ' + r.ms + 'ms: "' + r.text.split('\n')[0].slice(0, 40) + '"';
  });

  await check('the DOM monitor reports navigation and content', async () => {
    const seen = [];
    const mon = attachMonitor(page, { onEvent: (e) => seen.push(e), pollMs: 400, challenge: false });
    await mon.ready;
    await page.goto(FIXTURE + '&again=1', { waitUntil: 'load', timeout: 20000 });
    await new Promise((r) => setTimeout(r, 1200));
    mon.stop();
    const kinds = [...new Set(seen.map((e) => e.kind))];
    if (!kinds.includes('nav')) throw new Error('no nav event; saw: ' + kinds.join(','));
    if (!kinds.includes('dom')) throw new Error('no dom event; saw: ' + kinds.join(','));
    return 'events: ' + kinds.join(', ');
  });

  await check('a challenge in the page stops the run', async () => {
    await page.goto(CHALLENGE_FIXTURE, { waitUntil: 'load', timeout: 20000 });
    const c = await challengeOnPage(page);
    if (!c) throw new Error('the fixture has a .cf-turnstile container but nothing was detected');
    if (c.kind !== 'turnstile') throw new Error('detected "' + c.kind + '" instead of turnstile');
    return c.kind + ' at ' + c.selector;
  });

  await check('the run waits, and continues once the challenge is gone', async () => {
    // The pause is started, and then this test removes the container itself, the way a person clearing
    // the widget would leave the page: the module is not the thing that removes it, and it never touches
    // the widget at all.
    const paused = pauseForHuman(page, { step: 7, last: 'clicked Sign in', out: 'a challenge page appeared', timeoutMs: 30000, pollMs: 400, log: () => {} });
    await new Promise((r) => setTimeout(r, 1500));
    await page.evaluate(() => { const el = document.querySelector('.cf-turnstile'); if (el) el.remove(); });
    const r = await paused;
    if (!r.resumed) throw new Error('did not resume: ' + (r.reason || 'no reason'));
    if (!(r.waitedS > 0)) throw new Error('resumed without waiting (' + r.waitedS + 's)');
    if (!r.checkpoint || !r.checkpoint.file) throw new Error('no checkpoint was written');
    if (!fs.existsSync(r.checkpoint.file)) throw new Error('checkpoint file is missing: ' + r.checkpoint.file);
    const cp = JSON.parse(fs.readFileSync(r.checkpoint.file, 'utf8'));
    for (const k of ['step', 'last', 'out', 'kind', 'url', 'liveUrl']) if (!(k in cp)) throw new Error('checkpoint has no ' + k);
    const note = resumeNote(cp);
    if (!/\[resume\]/.test(note)) throw new Error('the resume note did not come out in the hub shape');
    return 'waited ' + r.waitedS + 's, checkpoint ' + path.basename(r.checkpoint.file) + ', resumed on ' + r.finalUrl;
  });

  try { await browser.disconnect(); } catch { /* already gone */ }
}

const failed = results.filter((r) => !r.ok);
if (asJson) {
  console.log(JSON.stringify({ ok: failed.length === 0, checks: results, passed: results.length - failed.length, failed: failed.length }, null, 2));
} else {
  say('');
  say((results.length - failed.length) + ' passed, ' + failed.length + ' failed');
  if (failed.length) say('failed: ' + failed.map((f) => f.name).join(', '));
}
process.exit(failed.length ? 1 : 0);
