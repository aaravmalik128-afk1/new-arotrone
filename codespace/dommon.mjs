// DOM monitoring for the Codespace browser: the page tells the loop when it moved, opened a dialog, grew
// a challenge frame or swapped its content, so a step does not have to guess from a screenshot.
//
//   const mon = attachMonitor(page, { onEvent: (e) => out('page: ' + e.kind + ' ' + e.url) });
//   ... later ...
//   mon.stop();
//
//   node codespace/dommon.mjs --seconds 60          watch the page he is looking at, print events
//   node codespace/dommon.mjs --seconds 0 --out x.jsonl   keep watching until Ctrl-C
//
// Events: nav (main frame navigated), load, frame (an iframe appeared, with its src), dialog (a
// javascript dialog opened, and what it said), dom (content changed: title, text size, dialogs on the
// page, alert regions, forms), challenge / challenge-cleared (a challenge appeared or went).
import fs from 'node:fs';
import path from 'node:path';
import { challengeOnPage } from './challenge.mjs';

// Installed into the page: report a bounded summary of what changed, not the DOM itself. A mutation
// observer on the whole tree fires constantly on a live site, so it is debounced and reduced here.
const OBSERVER = `(() => {
  if (window.__codespaceMonitor) return 'already';
  const summary = (why) => {
    try {
      window.__codespaceDomEvent({
        why,
        url: location.href,
        title: document.title,
        textChars: document.body ? document.body.innerText.replace(/\\s+/g, ' ').trim().length : 0,
        dialogs: document.querySelectorAll('dialog[open], [role=dialog], [aria-modal=true], .modal, .modal-dialog').length,
        alerts: document.querySelectorAll('[role=alert], .alert, .error, [aria-live=assertive]').length,
        forms: document.querySelectorAll('form').length,
        frames: [...document.querySelectorAll('iframe')].map((f) => String(f.src || '(no src)').slice(0, 200)),
      });
    } catch {}
  };
  let t = 0;
  const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => summary('mutation'), 400); });
  try { mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'disabled', 'open', 'src'] }); } catch {}
  window.__codespaceMonitor = mo;
  summary('installed');
  return 'installed';
})()`;

const now = () => new Date().toISOString();

export function attachMonitor(page, { onEvent = () => {}, pollMs = 1500, challenge = true, log = console.log } = {}) {
  const events = [];
  let stopped = false;
  let challengeKind = null;
  let timer = null;

  const emit = (e) => {
    const ev = { ts: now(), ...e };
    events.push(ev);
    try { onEvent(ev); } catch (err) { log('monitor handler failed: ' + String(err.message || err).slice(0, 120)); }
  };

  const urlOf = () => { try { return page.url(); } catch { return ''; } };

  // puppeteer re-injects exposed functions into each new document, so one call covers navigations
  const expose = typeof page.exposeFunction === 'function'
    ? page.exposeFunction('__codespaceDomEvent', (d) => emit({ kind: 'dom', url: d.url || urlOf(), title: d.title || '', detail: d }))
    : Promise.resolve();
  const install = () => { try { return page.evaluate(OBSERVER); } catch { return Promise.resolve(); } };

  // CDP is the backbone for navigation and dialogs: those are the events a DOM observer cannot see
  let cdp = null;
  const attachCdp = async () => {
    try {
      cdp = await page.createCDPSession();
      await cdp.send('Page.enable');
      cdp.on('Page.frameNavigated', (e) => {
        if (e.frame && e.frame.parentId) return;                       // only the main frame
        emit({ kind: 'nav', url: (e.frame && e.frame.url) || urlOf(), title: (e.frame && e.frame.name) || '', detail: { loaderId: e.frame && e.frame.loaderId } });
      });
      cdp.on('Page.frameAttached', (e) => emit({ kind: 'frame', url: urlOf(), detail: { frameId: e.frameId, parentFrameId: e.parentFrameId } }));
      cdp.on('Page.loadEventFired', () => emit({ kind: 'load', url: urlOf() }));
    } catch (e) { log('no CDP session for the monitor: ' + String(e.message || e).slice(0, 120)); }
  };

  // dialogs block the page, so they are recorded and then dismissed: the loop is told what the page
  // asked, and the page is left usable. Nothing is accepted on the page's behalf.
  const onDialog = async (d) => {
    emit({ kind: 'dialog', url: urlOf(), detail: { type: d.type(), message: String(d.message() || '').slice(0, 300) } });
    try { await d.dismiss(); } catch { /* already gone */ }
  };

  const tick = async () => {
    if (stopped) return;
    try { await install(); } catch { /* page mid-navigation */ }
    if (!challenge) return;
    try {
      const c = await challengeOnPage(page);
      if (c && c.kind !== challengeKind) { challengeKind = c.kind; emit({ kind: 'challenge', url: c.url || urlOf(), title: c.title || '', detail: { challengeKind: c.kind, selector: c.selector, box: c.box, frames: c.frames } }); }
      else if (!c && challengeKind) { emit({ kind: 'challenge-cleared', url: urlOf(), detail: { was: challengeKind } }); challengeKind = null; }
    } catch { /* page busy */ }
  };

  page.on?.('dialog', onDialog);

  const ready = (async () => {
    await expose;
    await attachCdp();
    await install().catch(() => {});
    emit({ kind: 'monitor', url: urlOf(), detail: { pollMs, watching: ['nav', 'load', 'frame', 'dialog', 'dom', 'challenge'] } });
    timer = setInterval(tick, Math.max(250, pollMs));
    if (timer.unref) timer.unref();
  })();

  return {
    events,
    ready,
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      try { page.off?.('dialog', onDialog); } catch { /* page gone */ }
      try { Promise.resolve(page.evaluate(() => { if (window.__codespaceMonitor) { window.__codespaceMonitor.disconnect(); window.__codespaceMonitor = null; } })).catch(() => {}); } catch { /* page gone */ }
      // detach is fire-and-forget: the caller may disconnect the browser right after stop(), and an
      // unawaited rejection here would surface as an uncaught error in the caller's process
      try { Promise.resolve(cdp?.detach?.()).catch(() => {}); } catch { /* already detached */ }
      emit({ kind: 'monitor-stopped', url: urlOf(), detail: { events: events.length } });
    },
  };
}

// One line per event for a person reading a log, and the whole object for a loop.
export function describeEvent(e) {
  if (!e) return '';
  switch (e.kind) {
    case 'nav': return 'navigated to ' + e.url;
    case 'load': return 'page finished loading ' + e.url;
    case 'frame': return 'a frame appeared on ' + e.url;
    case 'dialog': return 'the page opened a ' + (e.detail?.type || '') + ' dialog: ' + String(e.detail?.message || '').slice(0, 160);
    case 'challenge': return 'a ' + (e.detail?.challengeKind || 'unknown') + ' challenge appeared on ' + e.url;
    case 'challenge-cleared': return 'the ' + (e.detail?.was || '') + ' challenge is gone from ' + e.url;
    case 'dom': return 'content changed on ' + e.url + ' (' + (e.detail?.textChars ?? 0) + ' chars, ' + (e.detail?.dialogs ?? 0) + ' dialogs, ' + (e.detail?.frames?.length ?? 0) + ' frames)';
    case 'monitor': return 'monitoring ' + e.url;
    default: return e.kind + ' ' + (e.url || '');
  }
}

// ---- command line ----
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : d; };
  const has = (n) => process.argv.includes('--' + n);
  const seconds = Number(arg('seconds', 60));
  const out = arg('out', path.join(process.env.HUB_DATA || path.join(process.cwd(), 'data'), 'codespace', 'dom-events.jsonl'));
  const asJson = has('json');
  const { withBrowser } = await import('./cdp.mjs');
  await withBrowser(async (browser, page) => {
    if (out) fs.mkdirSync(path.dirname(out), { recursive: true });
    const mon = attachMonitor(page, {
      onEvent: (e) => {
        if (out) { try { fs.appendFileSync(out, JSON.stringify(e) + '\n'); } catch { /* disk */ } }
        console.log(asJson ? JSON.stringify(e) : now() + ' ' + describeEvent(e));
      },
    });
    await mon.ready;
    if (seconds > 0) await new Promise((r) => setTimeout(r, seconds * 1000));
    else await new Promise((r) => { process.on('SIGINT', r); process.on('SIGTERM', r); });
    mon.stop();
  }).catch((e) => { console.error('monitor: ' + String(e.message || e)); process.exitCode = 1; });
  process.exit();
}
