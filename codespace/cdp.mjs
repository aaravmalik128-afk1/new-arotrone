// One place to reach the Codespace browser. The stack starts a Chromium with its DevTools endpoint on
// HUB_CDP_PORT (9222), and every tool here attaches to that same browser instead of opening its own:
// OCR reads the page he is looking at, the DOM monitor watches it, and the challenge handoff keeps it.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const cdpPort = () => Number(process.env.HUB_CDP_PORT || 9222);
export const cdpUrl = () => String(process.env.HUB_CDP_URL || 'http://127.0.0.1:' + cdpPort()).replace(/\/+$/, '');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The browser belongs to the stack, not to the caller: connect, use, disconnect. Never close.
export async function connect({ timeoutMs = 15000 } = {}) {
  const url = cdpUrl();
  const t0 = Date.now();
  let last = null;
  while (Date.now() - t0 < Math.max(1000, timeoutMs)) {
    try { return await puppeteer.connect({ browserURL: url, defaultViewport: null, protocolTimeout: 120000 }); }
    catch (e) { last = e; await sleep(400); }
  }
  throw new Error('no Chrome at ' + url + ' (' + String((last && last.message) || last || '').slice(0, 120) + '); start it with: bash .devcontainer/start-stack.sh --chrome');
}

// The tab a person would be looking at: the last real one, not a devtools or blank helper page.
export async function pickPage(browser, { openIfNone = true } = {}) {
  const pages = await browser.pages();
  const usable = pages.filter((p) => !/^(devtools|chrome|about:blank)/i.test(String(p.url() || '')));
  if (usable.length) return usable[usable.length - 1];
  if (pages.length) return pages[pages.length - 1];
  return openIfNone ? browser.newPage() : null;
}

export async function withBrowser(fn, opts = {}) {
  const browser = await connect(opts);
  try { return await fn(browser, await pickPage(browser)); }
  finally { try { await browser.disconnect(); } catch { /* already gone */ } }
}

export async function version() {
  const r = await fetch(cdpUrl() + '/json/version', { signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error('CDP /json/version answered ' + r.status);
  return r.json();
}

// The live view link for this Codespace, for a message to him: the stack writes it when it starts,
// and CODESPACE_NAME rebuilds it when the file is not there yet.
export function liveViewUrl() {
  const port = process.env.HUB_LIVE_PORT || 6080;
  const run = process.env.HUB_CODESPACE_RUN || path.join(os.homedir(), '.codespace-browser');
  try {
    const u = fs.readFileSync(path.join(run, 'live-url'), 'utf8').trim();
    if (/^https?:\/\//.test(u)) return u;
  } catch { /* not started yet */ }
  if (process.env.CODESPACE_NAME) {
    return 'https://' + process.env.CODESPACE_NAME + '-' + port + '.' + (process.env.GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN || 'app.github.dev') + '/vnc.html?autoconnect=1&resize=scale&path=websockify';
  }
  return 'http://127.0.0.1:' + port + '/vnc.html?autoconnect=1&resize=scale&path=websockify';
}
