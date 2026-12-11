// Two real browsers: Obscura (default, light, one process per session) and bundled Chromium (screenshots + fallback, one op at a time).
import { chat } from './router.js'; import { createRequire } from 'node:module'; import fs from 'node:fs';
import os from 'node:os'; import crypto from 'node:crypto'; import path from 'node:path'; import { spawn, execFile } from 'node:child_process';
const BRD = () => process.env.HUB_BR || '/home/container/br';
const OBSX = () => process.env.HUB_OBS || path.join(BRD(), '..', 'obs', 'obscura');
const BAD = /^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.|\[?::1)/i;
const rq = () => createRequire(BRD() + '/');
const pup = () => { const p = rq()('puppeteer-core'); return p.default || p; };
const sessions = new Map(); let portSeq = 9400;
let fcfile = null; let chromeBr = null, chromeLaunch = null, lock = Promise.resolve();
export const withChrome = (fn) => { const p = lock.then(fn, fn); lock = p.catch(() => {}); return p; };
// live view taps get their own lane: a tap must never wait behind a job's page load or screenshot
let liveLock = Promise.resolve();
const withLive = (fn) => { const p = liveLock.then(fn, fn); liveLock = p.catch(() => {}); return p; };
export const PWDIR = () => process.env.HUB_PW || path.join(path.dirname(BRD()), 'pw');
export const pwSub = (t) => { const m = /^\{\{pw:([a-z0-9_-]{1,30})\}\}$/.exec(String(t ?? '').trim()); if (!m) return String(t ?? ''); const d = PWDIR(); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, m[1]); if (!fs.existsSync(f)) { const A = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const r = crypto.randomBytes(24); let s = ''; for (let i = 0; i < 20; i++) s += A[r[i] % A.length]; s = 'Q' + s.slice(1, 17) + 'a7' + 'K'; fs.writeFileSync(f, s, { mode: 0o600 }); } return fs.readFileSync(f, 'utf8'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- real Chrome: headful under Xvfb when the box has it, else headless=new ----
const FULLCHROME = () => process.env.HUB_CHROME || '/home/container/chrome/chrome-linux64/chrome';
const CHROMELIBS = () => process.env.HUB_CHROMELIBS || '/home/container/chrome/libs/root/usr/lib/x86_64-linux-gnu';
const EXTDIR = () => process.env.HUB_EXT || '/home/container/ext';
const PROFILEDIR = () => process.env.HUB_PROFILE || path.join(path.dirname(BRD()), 'profile', 'main');
const extDirs = () => { try { return fs.readdirSync(EXTDIR()).filter((x) => fs.existsSync(path.join(EXTDIR(), x, 'manifest.json'))); } catch { return []; } };
let xvfb = null, xvfbN = 0;
async function ensureDisplay() {
  if (/^(0|false|off)$/i.test(String(process.env.HUB_HEADFUL || ''))) return null;
  const cur = String(process.env.DISPLAY || '');
  if (cur && fs.existsSync('/tmp/.X11-unix/X' + cur.replace(/^:/, '').split('.')[0])) return cur;
  if (xvfb && xvfb.exitCode === null) return ':' + xvfbN;
  // the box ships its own Xvfb under xvfb/, and a bare PATH lookup never found it, so every session
  // ran headless even though a real display was sitting right there
  const bundled = '/home/container/xvfb/usr/bin/Xvfb';
  const known = ['/usr/bin/Xvfb', '/usr/local/bin/Xvfb', bundled].find((f) => fs.existsSync(f));
  const bins = known ? [known] : ['Xvfb'];
  const xroot = '/home/container/xvfb';
  // the bundled Xvfb needs libunwind, which the box does not ship: it is extracted here from the
  // Debian package, and xkbcomp comes the same way, or the server dies with "Failed to activate
  // virtual core keyboard". Both are plain libraries, nothing is patched or faked.
  const xlibs = [path.join(xroot, 'lu', 'usr', 'lib', 'x86_64-linux-gnu'), path.join(xroot, 'lib', 'x86_64-linux-gnu'), path.join(xroot, 'usr', 'lib', 'x86_64-linux-gnu')].filter((d) => fs.existsSync(d)).join(':');
  const xenv = { ...process.env };
  if (xlibs) xenv.LD_LIBRARY_PATH = xlibs + ':' + (process.env.LD_LIBRARY_PATH || '');
  const xbins = [path.join(xroot, 'xk', 'usr', 'bin'), path.join(xroot, 'usr', 'bin')].filter((d) => fs.existsSync(d)).join(':');
  if (xbins) xenv.PATH = xbins + ':' + (process.env.PATH || '');
  if (fs.existsSync(path.join(xroot, 'usr', 'share', 'X11', 'xkb'))) xenv.XKB_CONFIG_ROOT = path.join(xroot, 'usr', 'share', 'X11', 'xkb');
  for (const b of bins) {
    for (let n = 99; n < 104; n++) {
      let p; try { p = spawn(b, [':' + n, '-screen', '0', '1366x900x24', '-nolisten', 'tcp'], { stdio: ['ignore', 'ignore', 'pipe'], env: xenv }); } catch (e) { console.log('xvfb spawn err ' + String(e.message).slice(0, 100)); break; }
      let xerr = ''; try { p.stderr.on('data', (c) => { xerr = (xerr + String(c)).slice(-600); }); } catch {}
      const err = await new Promise((r) => { p.once('error', (e) => r(e)); setTimeout(() => r(null), 1500); });
      if (err) { console.log('xvfb start err ' + String(err.message || err).slice(0, 120)); break; }
      for (let i = 0; i < 24; i++) { if (fs.existsSync('/tmp/.X11-unix/X' + n)) { xvfb = p; xvfbN = n; console.log('xvfb up on :' + n); return ':' + n; } await sleep(150); }
      if (xerr) console.log('xvfb said: ' + xerr.replace(/\s+/g, ' ').slice(0, 300));
      try { p.kill(); } catch {}
    }
  }
  return null;
}
async function chromeBrowser() {
  if (chromeBr?.connected) return chromeBr;
  if (!chromeLaunch) chromeLaunch = (async () => {
    const tdir = path.join(BRD(), '..', 'tmp'); fs.mkdirSync(tdir, { recursive: true }); process.env.TMPDIR = tdir; // /tmp is a 100 MB tmpfs
    try { // Devanagari + emoji fonts (official Google Fonts repo), copied into fontconfig's dir
      const fd = process.env.HUB_FONTS || path.join(BRD(), '..', 'fonts'); fs.mkdirSync(fd, { recursive: true });
      for (const [f, u] of [['dev.ttf', 'https://github.com/google/fonts/raw/main/ofl/notosansdevanagari/NotoSansDevanagari%5Bwdth%2Cwght%5D.ttf'], ['emoji-mono.ttf', 'https://github.com/google/fonts/raw/main/ofl/notoemoji/NotoEmoji%5Bwght%5D.ttf']]) { const t = path.join(fd, f); if (!fs.existsSync(t)) { const r = await fetch(u, { redirect: 'follow', signal: AbortSignal.timeout(60000) }); if (r.ok) fs.writeFileSync(t, Buffer.from(await r.arrayBuffer())); } }
      fcfile = path.join(fd, 'fonts.conf'); fs.writeFileSync(fcfile, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${fd}</dir><dir>${path.join(tdir, 'fonts')}</dir><cachedir>${path.join(tdir, 'fc-cache')}</cachedir></fontconfig>`);
    } catch (e) { console.log('font setup err', e.message); }
    const full = fs.existsSync(FULLCHROME());
    const disp = full ? await ensureDisplay() : null;
    const prof = PROFILEDIR(); fs.mkdirSync(prof, { recursive: true });
    const ex = extDirs().map((x) => path.join(EXTDIR(), x));
    const extArgs = ex.length ? ['--disable-extensions-except=' + ex.join(','), '--load-extension=' + ex.join(',')] : [];
    // ordinary desktop flags only: the stealth flag and the forced GPU-off were themselves tells, and
    // with a real display Chrome renders the way a person's Chrome does
    const common = ['--no-sandbox', '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check', '--lang=en-US', '--window-size=1366,900', '--window-position=0,0', '--enable-unsafe-swiftshader', '--user-data-dir=' + prof, ...extArgs];
    if (globalThis.__HUBKEYS?.relaylocal) common.push('--proxy-server=http://127.0.0.1:18080');
    if (full) {
      const env = { ...process.env, LD_LIBRARY_PATH: CHROMELIBS() + ':' + (process.env.LD_LIBRARY_PATH || '') };
      if (fcfile) env.FONTCONFIG_FILE = fcfile;
      if (disp) env.DISPLAY = disp;
      globalThis.__BROWSERMODE = (disp ? 'headful-xvfb' + disp : 'fullchrome-headless-new') + (ex.length ? '+ext' + ex.length : '');
      try {
        chromeBr = await pup().launch({ executablePath: FULLCHROME(), headless: false, ignoreDefaultArgs: ['--enable-automation', '--headless', '--disable-extensions'], args: disp ? common : [...common, '--headless=new'], env, timeout: 60000 });
        return chromeBr;
      } catch (e) { console.log('full chrome launch failed: ' + String(e.message).slice(0, 200)); }
    }
    let chromium; try { chromium = rq()('@sparticuz/chromium'); } catch (e) { throw new Error('chromium not installed yet'); }
    chromium = chromium.default || chromium;
    const exe = await chromium.executablePath();
    globalThis.__BROWSERMODE = 'sparticuz-shell' + (ex.length ? '+ext' + ex.length : '');
    chromeBr = await pup().launch({ args: [...chromium.args.filter((a) => !/^--(single-process|user-data-dir)/.test(a)), '--no-sandbox', '--disable-gpu', ...(globalThis.__HUBKEYS?.relaylocal ? ['--proxy-server=http://127.0.0.1:18080'] : []), '--user-data-dir=' + prof], executablePath: exe, headless: 'shell', env: fcfile ? { ...process.env, FONTCONFIG_FILE: fcfile } : process.env });
    return chromeBr;
  })().finally(() => { chromeLaunch = null; });
  return chromeLaunch;
}
export const browserMode = () => globalThis.__BROWSERMODE || 'not started';
export const openChromeBrowser = () => chromeBrowser();
async function newChromePage() {
  const b = await chromeBrowser(); const p = await b.newPage();
  // A normal desktop window. 720x1200 with a 1.5 pixel ratio read as a phone-shaped desktop, which is
  // one of the things a challenge looks at; Clerk and Turnstile both render whole at 1280x900.
  await p.setViewport({ width: 1280, height: 900, deviceScaleFactor: 1 });
  globalThis.__VP = { vw: 1280, vh: 900 };
  try {
    const v = await b.version();
    const full = String(v).replace('HeadlessChrome', 'Chrome');
    const major = (full.match(/\/(\d+)\./) || [])[1] || '0';
    // The UA string and the client hints have to tell the same story, or the pair itself is the tell.
    const meta = { brands: [{ brand: 'Google Chrome', version: major }, { brand: 'Chromium', version: major }, { brand: 'Not_A Brand', version: '24' }], fullVersionList: [{ brand: 'Google Chrome', version: full.split('/')[1] || major }, { brand: 'Chromium', version: full.split('/')[1] || major }, { brand: 'Not_A Brand', version: '24.0.0.0' }], platform: 'Linux', platformVersion: '6.8.0', architecture: 'x86', model: '', mobile: false, bitness: '64', wow64: false };
    const ua = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ${full} Safari/537.36`;
    const cdp = await p.createCDPSession();
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: ua, acceptLanguage: 'en-US,en;q=0.9', platform: 'Linux x86_64', userAgentMetadata: meta }).catch(() => {});
    // the box sits in Singapore, so the clock should agree with the address the site sees
    await cdp.send('Emulation.setTimezoneOverride', { timezoneId: process.env.HUB_TZ || 'Asia/Singapore' }).catch(() => {});
    await p.setExtraHTTPHeaders({ 'accept-language': 'en-US,en;q=0.9' }).catch(() => {});
    // screen has to be at least the window, and a real desktop screen is bigger than the page
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false, screenWidth: 1366, screenHeight: 900, screenOrientation: { type: 'landscapePrimary', angle: 0 } }).catch(() => {});
    await p.evaluateOnNewDocument(() => {
      try { Object.defineProperty(navigator, 'webdriver', { get: () => false }); } catch {}
      try { Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] }); } catch {}
    });
  } catch (e) { console.log('page setup err', String(e.message).slice(0, 120)); }
  p.setDefaultTimeout(20000); return p;
}
async function newObsPage(S) {
  const exe = OBSX(); if (!fs.existsSync(exe)) throw new Error('obscura not installed');
  S.port = portSeq++; S.proc = spawn(exe, ['serve', '--port', String(S.port)], { stdio: 'ignore' }); S.proc.on('exit', () => { S.dead = true; });
  for (let i = 0; i < 30; i++) { try { const r = await fetch(`http://127.0.0.1:${S.port}/json/version`, { signal: AbortSignal.timeout(500) }); if (r.ok) break; } catch {} await sleep(200); if (i === 29) throw new Error('obscura did not start'); }
  S.br = await pup().connect({ browserURL: `http://127.0.0.1:${S.port}`, defaultViewport: { width: 1280, height: 800 } });
  const p = await S.br.newPage(); p.setDefaultTimeout(20000); return p;
}
export async function sess(sid, force) {
  let S = sessions.get(sid);
  if (S && !S.dead && (!force || S.engine === force)) return S;
  if (S) await closeSession(sid);
  S = { sid, engine: force || 'obscura', url: '' }; sessions.set(sid, S);
  if (S.engine === 'obscura') { try { S.page = await newObsPage(S); } catch (e) { await closeSession(sid, true); S = { sid, engine: 'chromium', url: '', note: 'obscura unavailable: ' + e.message.slice(0, 60) }; sessions.set(sid, S); } }
  if (S.engine === 'chromium') S.page = await withChrome(newChromePage);
  return S;
}
// Several pages at once, each addressable by a name. One session, several tabs: the active tab is what
// every other browser tool then reads, clicks or types into.
export async function tabTool(args = {}, ctx = {}) {
  const sid = ctx.sid || 'chat';
  const action = String(args.action || 'list').toLowerCase();
  if (!['list', 'new', 'switch', 'close'].includes(action)) return 'error: unknown action "' + action + '". Use list, new, switch or close.';
  if (args.url && !/^https?:\/\//i.test(String(args.url))) return 'error: only http(s) urls can be opened in a tab';
  const S = ctx.S || await sess(sid, 'chromium');
  S.tabs ||= new Map();
  const describe = (name, p) => name + (p === S.page ? ' (active)' : '') + ' ' + String(p.url ? p.url() : '').slice(0, 120);
  try {
    if (action === 'list') {
      const rows = [...S.tabs.entries()].map(([name, p]) => describe(name, p));
      return rows.length ? rows.join('\n') : 'no extra tabs open; the main page is the only one';
    }
    if (action === 'new') {
      const name = String(args.name || 'tab' + (S.tabs.size + 1)).slice(0, 40);
      if (S.tabs.has(name)) return 'error: a tab called ' + name + ' already exists. Switch to it, or close it first.';
      if (args.url && !/^https?:\/\//i.test(String(args.url))) return 'error: only http(s) urls';
      const p = await withChrome(ctx.newPage || newChromePage);
      S.tabs.set(name, p);
      S.page = p;
      S.url = String(p.url());
      if (args.url) await withChrome(() => p.goto(String(args.url), { waitUntil: 'domcontentloaded', timeout: 30000 })).catch(() => {});
      return 'opened tab ' + name + ' and made it the active one: ' + String(p.url()).slice(0, 140);
    }
    if (action === 'switch') {
      const name = String(args.name || '');
      const p = S.tabs.get(name);
      if (!p) return 'error: no tab called ' + name + '. Open one with action=new, or list them.';
      S.page = p;
      S.url = String(p.url());
      return 'switched to ' + name + ': ' + String(p.url()).slice(0, 140);
    }
    if (action === 'close') {
      const name = String(args.name || '');
      const p = S.tabs.get(name);
      if (!p) return 'error: no tab called ' + name;
      S.tabs.delete(name);
      if (S.page === p) { const first = [...S.tabs.values()][0]; S.page = first || (await withChrome(ctx.newPage || newChromePage)); S.url = String(S.page.url ? S.page.url() : ''); }
      try { await p.close(); } catch {}
      return 'closed tab ' + name + (S.page ? '; active tab is now ' + String(S.page.url()).slice(0, 120) : '');
    }
    return 'error: unknown action "' + action + '"';
  } catch (e) {
    return 'error: ' + String(e.message || 'tab action failed').slice(0, 200);
  }
}

// Set a file input on the page from a file in the work dir, with no OS dialog. Chrome does this through
// the devtools protocol, so it works headless.
export async function uploadToPage(sid, args = {}, ctx = {}) {
  const root = process.env.HUB_WORK || process.cwd();
  const rel = String(args.path || '');
  const abs = path.resolve(root, rel);
  if (!abs.startsWith(path.resolve(root) + path.sep)) return 'error: the file has to be inside the work dir';
  if (!fs.existsSync(abs)) return 'error: no such file in the work dir: ' + rel;
  const S = ctx.S || await sess(sid || 'chat', 'chromium');
  const page = S && S.page;
  if (!page) return 'error: there is no page open to upload to';
  const selector = String(args.selector || 'input[type=file]');
  try {
    const el = await withChrome(() => page.$(selector));
    if (!el) return 'error: nothing on the page matches ' + selector + '. Read the page first and give the file input selector.';
    await withChrome(() => el.uploadFile(abs));
    let extra = '';
    if (args.submit) { await withChrome(() => el.evaluate((n) => { const f = n.form; if (f) f.requestSubmit ? f.requestSubmit() : f.submit(); })); extra = ', and the form was submitted'; }
    return 'attached ' + path.basename(abs) + ' (' + Math.round(fs.statSync(abs).size / 1024) + ' KB) to ' + selector + extra;
  } catch (e) {
    return 'error: ' + String(e.message || 'upload failed').slice(0, 200);
  }
}

// Screen recording of the browser session itself: JPEG frames of the live page, muxed into an mp4.
// No display capture and no x11grab, so it works on a headless box and records exactly what the page
// shows. The capture is here; turning frames into a video lives in mediaedit.js.
//
// Frames come from Page.captureScreenshot in a loop, not from Page.startScreencast. On this box Chrome
// runs as headless shell, and there the screencast produced no frames at all in 3 seconds on an animating
// page while screenshots produced 27 - the recording used to fail with "the page produced no frames"
// right after a page that had clearly loaded. A screenshot loop is the thing that works here; identical
// consecutive frames are dropped, and each frame keeps its own timestamp so a still stretch plays for as
// long as it lasted.
export async function recordScreen(sid = 'chat', seconds = 10, opts = {}) {
  const S = await sess(sid, 'chromium');
  const page = S && S.page;
  if (!page || typeof page.screenshot !== 'function') throw new Error('there is no Chromium page to record');
  if (opts.url) await withChrome(() => page.goto(String(opts.url), { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {}));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hubrec-'));
  const quality = Math.max(40, Math.min(90, Number(opts.quality) || 70));
  const fps = Math.max(2, Math.min(20, Number(opts.fps) || 8));
  const ms = Math.max(1000, Math.min(60000, (Number(seconds) || 10) * 1000));
  const frames = []; let prev = null; let shotErr = '';
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const started = Date.now();
    let buf = null;
    try { buf = await withChrome(() => page.screenshot({ type: 'jpeg', quality, optimizeForSpeed: true })); }
    catch (e) { shotErr = String(e.message || e).slice(0, 140); break; }
    if (buf && buf.length) {
      if (!prev || buf.length !== prev.length || !buf.equals(prev)) {
        const file = path.join(dir, 'f' + String(frames.length).padStart(5, '0') + '.jpg');
        fs.writeFileSync(file, buf);
        frames.push({ file, ts: (started - t0) / 1000 });
        prev = buf;
      }
    }
    const wait = Math.round(1000 / fps) - (Date.now() - started);
    if (wait > 0) await sleep(wait);
  }
  if (!frames.length) throw new Error('the page produced no frames' + (shotErr ? ' (' + shotErr + ')' : '') + ' - this usually means the tab was closed');
  // A still page is one frame, and one frame plus a default tail is a fifth of a second: a 3 second
  // recording of a page that does not move came out 0.27s long. This closing entry holds the last frame
  // until the end of the window, so the video lasts as long as the recording asked for.
  frames.push({ file: frames[frames.length - 1].file, ts: ms / 1000, hold: true });
  return { dir, frames, seconds: ms / 1000, fps, engine: S.engine };
}

// Profile helpers: what a browser session IS (engine, url, cookies count), how to take a copy of its
// state out to a file, and how to close it and free the memory. Hermes had these as CLI helpers; here
// they are three actions on one tool.
export function profileList() {
  const rows = [];
  for (const S of sessions.values()) rows.push({ sid: S.sid, engine: S.engine, url: String(S.url || '').slice(0, 120), open: !!(S.page && !S.dead) });
  return rows;
}
export async function profileExport(sid = 'chat', dir) {
  const S = sessions.get(sid);
  if (!S || !S.page) return { error: 'no open browser session for "' + sid + '"' };
  // Chromium sessions can hand over their real cookie jar; an Obscura session is a CLI page with no
  // context object, so its export says what it actually knows instead of failing with a TypeError.
  let st = null; let note = '';
  try {
    if (typeof S.page?.context === 'function') st = await S.page.context().storageState(); // playwright
    else if (typeof S.page?.createCDPSession === 'function') {                            // puppeteer
      const cdp = await S.page.createCDPSession();
      const r = await cdp.send('Network.getAllCookies');
      st = { engine: S.engine, url: String(S.url || ''), cookies: (r && r.cookies) || [], origins: [] };
      try { await cdp.detach(); } catch {}
    }
  } catch (e) { note = 'could not read the cookie jar: ' + String(e.message || e).slice(0, 120); }
  if (!st) {
    st = { engine: S.engine, url: String(S.url || ''), cookies: [], origins: [], note: note || ('engine ' + S.engine + ' keeps no cookie jar to export; open the page with engine=chromium to export one') };
  }
  const base = dir || path.join(process.env.HUB_DATA || '/home/container/data', 'profiles');
  const file = path.join(base, sid + '-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
  try { fs.mkdirSync(base, { recursive: true }); fs.writeFileSync(file, JSON.stringify(st, null, 1)); } catch (e) { return { error: 'could not write the export: ' + String(e.message || e).slice(0, 120) }; }
  return { file, bytes: fs.statSync(file).size, cookies: (st.cookies || []).length, origins: (st.origins || []).length, note: st.note || '' };
}
export async function profileClose(sid = 'chat') {
  const had = sessions.has(sid);
  await closeSession(sid);
  return { closed: had, remaining: profileList().map((r) => r.sid) };
}
export async function closeSession(sid, keep) { const S = sessions.get(sid); if (!S) return; if (!keep) sessions.delete(sid); try { await S.page?.close(); } catch {} try { S.br?.disconnect(); } catch {} try { S.proc?.kill('SIGKILL'); } catch {} }
export function browserStats() { const ch = (() => { try { const pid = chromeBr?.process?.()?.pid; return pid ? [{ sid: 'chromium-shared', engine: 'chromium', url: '', rssMB: Math.round(Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] || 0) / 1024) }] : []; } catch { return []; } })(); return [...ch, ...[...sessions.values()].map((S) => { let rss = 0; try { const pid = S.engine === 'obscura' ? S.proc?.pid : chromeBr?.process?.()?.pid; if (pid) rss = Number(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] || 0) / 1024; } catch {} return { sid: S.sid, engine: S.engine, url: S.url, rssMB: Math.round(rss) }; })]; }

const view = async (S) => {
  const p = S.page; const strict = S.engine === 'chromium';
  const d = await p.evaluate((strict) => {
    document.querySelectorAll('[data-hubid]').forEach((e) => e.removeAttribute('data-hubid'));
    const els = [...document.querySelectorAll('a[href],button,input,select,textarea,[role=button],[onclick]')].filter((e) => { if (e.type === 'hidden') return false; if (!strict) return true; const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden'; }).slice(0, 60);
    const items = els.map((e, i) => { e.setAttribute('data-hubid', i + 1); const t = (e.innerText || e.value || e.placeholder || e.getAttribute('aria-label') || e.title || '').trim().replace(/\s+/g, ' ').slice(0, 60); return `[${i + 1}] ${e.tagName.toLowerCase()}${e.type ? ':' + e.type : ''}${e.name ? ' name=' + e.name : ''} "${t}"${e.tagName === 'A' ? ' -> ' + (e.getAttribute('href') || '').slice(0, 70) : ''}`; });
    return { title: document.title, text: (document.body?.innerText || document.body?.textContent || '').replace(/\n{3,}/g, '\n\n').slice(0, 3500), items };
  }, strict);
  S.url = p.url(); S.items = d.items;
  return `[engine ${S.engine}]${S.note ? ' ' + S.note : ''}\nurl ${S.url}\ntitle ${d.title}\ntext:\n${d.text}\n\nclickable/inputs (use the number):\n${d.items.join('\n')}`;
};
const sel = (t) => (/^\d+$/.test(String(t)) ? `[data-hubid="${t}"]` : String(t));
const settle = async (p) => { await p.waitForNavigation({ waitUntil: 'load', timeout: 6000 }).catch(() => {}); await sleep(700); };

// every browser action gets a hard time limit, so one stuck call cannot silently block a whole chat turn or job
const withActTimeout = (p, name, a) => {
  // heavy pages (Google sign-in, bank portals) can legitimately take a while; a submit gets longer still
  const base = Number(process.env.HUB_ACT_TIMEOUT_MS || 90000);
  const ms = a && a.submit ? base * 2 : base; let t;
  return Promise.race([p, new Promise((res) => { t = setTimeout(() => res('error: ' + name + ' timed out after ' + Math.round(ms / 1000) + 's (the page stopped responding). Re-read the page with browser_read, then retry with a different element or a different method.'), ms); })]).finally(() => clearTimeout(t));
};
async function act(S, name, a) {
  const p = S.page;
  if (name === 'browser_open') {
    let u = String(a.url || ''); if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    if (BAD.test(new URL(u).hostname)) return 'refused: private address';
    const perr = []; if (S.engine === 'chromium') { p.on('pageerror', (e) => perr.push(String(e.message).slice(0, 120))); p.on('requestfailed', (q) => perr.push('reqfail ' + q.url().slice(0, 70))); }
    S.lastUrl = u; const r = await p.goto(u, { waitUntil: S.engine === 'obscura' ? 'load' : 'networkidle2', timeout: 30000 });
    if (S.engine === 'obscura') await sleep(2500);
    if (a.wait_s) await sleep(Math.min(Number(a.wait_s) || 0, 20) * 1000);
    return `status ${r?.status?.()}\n` + (perr.length ? 'errors: ' + perr.slice(0, 4).join(' | ') + '\n' : '') + (await view(S));
  }
  if (name === 'browser_read') return await view(S);
  if (name === 'browser_click') {
    const clickFn = (t, isNum, label) => {
      const low = String(isNum && label ? label : t).toLowerCase(); const vis = (e) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 2 && r.height > 2 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
      const docs = [document]; for (const f of document.querySelectorAll('iframe')) { try { if (f.contentDocument) docs.push(f.contentDocument); } catch {} }
      let el = null;
      if (isNum) el = document.querySelector(`[data-hubid="${t}"]`);
      if (!el && !isNum) for (const d of docs) { try { el = d.querySelector(t); } catch {} if (el) break; }
      if (!el && !low) return 'none';
      if (!el) { const all = []; for (const d of docs) all.push(...d.querySelectorAll('a,button,[role=button],[role=link],[role=tab],input[type=submit],input[type=button],label,summary,[onclick],[tabindex],div,span,li')); const txt = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').trim().toLowerCase(); const m = all.filter((e) => vis(e) && txt(e).includes(low)); const exact = m.filter((e) => txt(e) === low); const pool = exact.length ? exact : m; pool.sort((a, b) => (a.innerText || '').length - (b.innerText || '').length); el = pool[0] || null; }
      if (!el) return 'none';
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') return 'disabled';
      el.scrollIntoView?.({ block: 'center' }); for (const ev of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) el.dispatchEvent(new MouseEvent(ev, { bubbles: true, cancelable: true })); el.click(); return 'ok';
    };
    let res = 'none'; for (let k = 0; k < 8; k++) { const isN = /^\d+$/.test(String(a.target)); const lab = isN ? ((S.items || [])[Number(a.target) - 1] || '').match(/"(.*)"/)?.[1] || '' : ''; try { res = await p.evaluate(clickFn, String(a.target), isN, lab); } catch (e) { if (/context was destroyed|navigat|detached|Target closed|Session closed/i.test(String(e.message))) { res = 'ok'; } else throw e; } if (res === 'ok') break; await sleep(1000); }
    const ok = res === 'ok';
    if (!ok) return res === 'disabled' ? 'error: element found but DISABLED (form may not have accepted the typed input, check field value/format, then try again or type it again)' : 'error: element not found after 8 tries (waited 8s, searched visible buttons, links, divs, same-origin iframes)';
    await settle(p); if (S.engine === 'obscura') await sleep(1500); return await view(S);
  }
  if (name === 'browser_type') {
    const text = pwSub(a.text); const q = sel(a.target);
    // Fill through Chrome's own input path: locate the field, scroll it into view, click its centre,
    // clear it, then insert the text as a trusted input event. The high level click/type helpers stall
    // ~30s per event on this box, which is why every fill used to die on the 90s action timeout.
    // Clerk and friends mount their fields a beat after load, so wait for the selector before giving up.
    let box = null;
    for (let i = 0; i < 16 && !box; i++) {
      box = await p.evaluate((sel2) => { const el = document.querySelector(sel2); if (!el) return null; el.scrollIntoView({ block: 'center', inline: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), type: el.type || '', tag: el.tagName }; }, q).catch(() => null);
      if (!box) await sleep(500);
    }
    if (!box) return 'error: field not found after 8s: ' + q;
    let how = 'cdp'; let focusInfo = { ok: true, focus: '', overlay: '' };
    try {
      if (!p.__cdp) p.__cdp = await p.createCDPSession();
      const send = (m, o) => p.__cdp.send(m, o).catch(() => {});
      // Something can sit over a field and eat the click: Chrome's own autofill dropdown, a tooltip, a
      // sticky header. Escape and blur first, then click, then check the focus actually landed on THIS
      // field before a single key is sent. PythonAnywhere's login refused text until this was added.
      send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 27, code: 'Escape', key: 'Escape' });
      send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 27, code: 'Escape', key: 'Escape' });
      await p.evaluate(() => { try { document.activeElement && document.activeElement.blur(); } catch {} }).catch(() => {});
      await sleep(70);
      send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y, button: 'none', buttons: 0 });
      send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', buttons: 1, clickCount: 1 });
      send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(90);
      focusInfo = await p.evaluate((sel2) => {
        const el = document.querySelector(sel2);
        const nm = (e) => e ? (e.tagName + (e.id ? '#' + e.id : '') + (e.name ? '[' + e.name + ']' : '')) : 'none';
        if (!el) return { ok: false, focus: 'field gone', overlay: '' };
        let a = document.activeElement;
        let same = a === el || (a && a.contains && a.contains(el)) || (a && a.shadowRoot && a.shadowRoot.activeElement === el);
        if (!same) { try { el.focus(); } catch {} a = document.activeElement; same = a === el; }
        const r = el.getBoundingClientRect();
        const over = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return { ok: !!same, focus: nm(a), overlay: nm(over) };
      }, q).catch(() => ({ ok: false, focus: 'unknown', overlay: '' }));
      if (!focusInfo.ok) how = 'focus-retry';
      await p.evaluate((sel2) => { const el = document.querySelector(sel2); try { el.select?.(); } catch {} }, q).catch(() => {});
      send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 8, code: 'Backspace', key: 'Backspace' });
      send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 8, code: 'Backspace', key: 'Backspace' });
      await sleep(60);
      await p.__cdp.send('Input.insertText', { text: String(text) });
      const mid = await p.evaluate((sel3) => { const el = document.querySelector(sel3); return el ? String(el.value ?? '') : null; }, q).catch(() => null);
      if (!String(mid || '').length) { await cdpKeys(p, text); how = 'keys'; }
    } catch (e) { how = 'fallback'; }
    let now = await p.evaluate((sel2) => { const el = document.querySelector(sel2); return el ? String(el.value ?? '') : null; }, q).catch(() => null);
    if (now === null) return 'error: field disappeared after typing: ' + q;
    if (!String(now).length) {
      await setValueEvent(p, q, String(text));
      await sleep(120);
      now = await p.evaluate((sel2) => { const el = document.querySelector(sel2); return el ? String(el.value ?? '') : null; }, q).catch(() => null);
      how = 'fallback';
    }
    if (!String(now || '').length) {
      // Keyboard only: put focus on the field before it, then Tab into the target and type. This is the
      // path that works when the click lands on something painted over the field.
      await p.evaluate((sel2) => {
        const el = document.querySelector(sel2); if (!el) return;
        const all = [...document.querySelectorAll('input,textarea,select,button,a[href]')].filter((e) => e.offsetParent !== null && !e.disabled);
        const i = all.indexOf(el); const prev = all[i - 1];
        if (prev) { try { prev.focus(); } catch {} } else { try { document.activeElement && document.activeElement.blur(); } catch {} }
      }, q).catch(() => {});
      try {
        await p.__cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 9, code: 'Tab', key: 'Tab' });
        await p.__cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 9, code: 'Tab', key: 'Tab' });
      } catch {}
      await sleep(120);
      await cdpKeys(p, text);
      await sleep(200);
      now = await p.evaluate((sel2) => { const el = document.querySelector(sel2); return el ? String(el.value ?? '') : null; }, q).catch(() => null);
      how = 'tab-keys';
    }
    if (!String(now || '').length) {
      const f = await p.evaluate(() => { const a = document.activeElement; return a ? (a.tagName + (a.id ? '#' + a.id : '') + (a.name ? '[' + a.name + ']' : '')) : 'none'; }).catch(() => 'unknown');
      return 'error: field "' + q + '" still empty after typing. Focus was on ' + f + ' when it failed, and the element at the field\'s centre was ' + (focusInfo.overlay || 'unknown') + '. Nothing was entered. Stop here.';
    }
    // a password field that swallowed characters looks fine in a masked read-back, so compare lengths:
    // Clerk told Arow "must contain 15 or more characters" on a 20 character password that arrived as 13.
    if (box.type === 'password' && String(now).length !== String(text).length) {
      const want = String(text).length;
      await p.evaluate((sel4) => { const el = document.querySelector(sel4); try { el.focus(); el.select(); } catch {} }, q).catch(() => {});
      try { await p.__cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', windowsVirtualKeyCode: 65, code: 'KeyA', key: 'a', modifiers: 2 }); await p.__cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 65, code: 'KeyA', key: 'a', modifiers: 2 }); await p.__cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 8, code: 'Backspace', key: 'Backspace' }); await p.__cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 8, code: 'Backspace', key: 'Backspace' }); } catch {}
      await sleep(120);
      await cdpKeys(p, text);
      await sleep(200);
      now = await p.evaluate((sel5) => { const el = document.querySelector(sel5); return el ? String(el.value ?? '') : null; }, q).catch(() => null);
      if (String(now || '').length !== want) return 'error: password field took ' + String(now || '').length + ' of ' + want + ' characters after a clean retype. Stop here, the field is dropping input.';
      how = 'keys-retyped';
    }
    if (a.submit) { await sleep(250); await p.evaluate((q2) => { const el = document.querySelector(q2); if (!el) return false; const f = el.form; if (f?.requestSubmit) f.requestSubmit(); else if (f) f.submit(); return true; }, q).catch(() => false); await settle(p); if (S.engine === 'obscura') await sleep(1500); return await view(S); }
    return 'typed into ' + q + ' (' + how + '); value now ' + (box.type === 'password' ? 'masked (' + String(now).length + ' chars)' : '"' + String(now).slice(0, 60) + '"');
  }
  return 'unknown browser tool';
}

// Screenshot quality gate: wait for load + network idle, check the DOM and the picture, retry, never send a bad one.
const BAD_TITLE = /(access denied|just a moment|attention required|403 forbidden|404|not found|service unavailable|bad gateway|error)/i;
async function pageHealth(p) {
  return await p.evaluate(() => {
    const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 8 && r.height > 8 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; };
    const text = (document.body?.innerText || '').trim();
    const spin = [...document.querySelectorAll('[class*=spinner i],[class*=loading i],[class*=skeleton i],[class*=loader i],[class*=shimmer i],[role=progressbar],[aria-busy=true],.sp')].filter(vis).length;
    const anim = document.getAnimations ? document.getAnimations().filter((a) => a.playState === 'running' && a.effect?.getComputedTiming?.().iterations === Infinity).length : 0;
    const imgs = [...document.images].filter(vis); const broken = imgs.filter((i) => !i.complete).length;
    return { ready: document.readyState, title: document.title, textLen: text.length, spin, anim, imgs: imgs.length, broken, h: document.documentElement.scrollHeight };
  });
}
async function visionVerdict(jpeg) {
  try {
    const r = await chat([{ role: 'user', content: [{ type: 'text', text: 'Is this screenshot a fully loaded web page with real content? Answer BAD if it is mostly blank, a loading spinner, a skeleton/placeholder, or an error/blocked page. Otherwise GOOD. Reply with one word, GOOD or BAD, then a short reason.' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,' + jpeg.toString('base64') } }] }], { role: 'vision', only: 'nvidia' });
    return String(r.message.content || '').trim().slice(0, 160);
  } catch (e) { return 'UNKNOWN (' + e.message.slice(0, 60) + ')'; }
}
export async function goodShot(p, { full = false, reload = false, url = '' } = {}) {
  const log = [];
  for (let att = 1; att <= 3; att++) {
    try {
      if (att === 2 && url) await p.goto(url, { waitUntil: 'load', timeout: 30000 }).catch(() => {});
      await p.waitForNetworkIdle({ idleTime: 900, timeout: 15000 }).catch(() => {});
      await sleep(att === 1 ? 800 : 3500);
      const h = await pageHealth(p); const why = [];
      if (h.ready !== 'complete') why.push('not fully loaded');
      if (h.textLen < 20 && h.imgs === 0) why.push('almost no content');
      if (h.spin) why.push('spinner/skeleton visible');
      if (h.broken) why.push(h.broken + ' images still loading');
      if (BAD_TITLE.test(h.title) && h.textLen < 600) why.push('error-looking page title "' + h.title.slice(0, 40) + '"');
      if (!why.length) {
        const jpeg = await p.screenshot({ type: 'jpeg', quality: 55, fullPage: false });
        const v = await visionVerdict(jpeg);
        if (/^BAD/i.test(v)) why.push('vision check: ' + v); else { const buf = await p.screenshot({ type: 'png', fullPage: !!full }); log.push(`attempt ${att}: ok (dom ok, vision: ${v.slice(0, 50)})`); return { buf, log }; }
      }
      log.push(`attempt ${att}: rejected (${why.join('; ')})`);
    } catch (e) { log.push(`attempt ${att}: error ${e.message.slice(0, 60)}`); }
  }
  return { buf: null, log };
}

// Raw CDP typing: the high level keyboard helper stalls on this box, and Input.insertText is ignored by
// some controlled inputs (Clerk's one-time-code field among them). Real key events through the browser
// input path are what a person's keyboard produces, so they land where insertText does not.
async function cdpKeys(p, text) {
  if (!p.__cdp) p.__cdp = await p.createCDPSession();
  const s = String(text);
  for (const ch of s) {
    const vk = /[0-9]/.test(ch) ? 48 + Number(ch) : ch.toUpperCase().charCodeAt(0);
    await p.__cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch, code: /[0-9]/.test(ch) ? 'Digit' + ch : 'Key' + ch.toUpperCase(), windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }).catch(() => {});
    await p.__cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code: /[0-9]/.test(ch) ? 'Digit' + ch : 'Key' + ch.toUpperCase(), windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }).catch(() => {});
  }
}
// last resort that still goes through the page's own event handlers, which is what React reads
async function setValueEvent(p, sel2, text) {
  return await p.evaluate((q, tx) => { const el = document.querySelector(q); if (!el) return false; const proto = Object.getPrototypeOf(el); const set = Object.getOwnPropertyDescriptor(proto, 'value')?.set; if (set) set.call(el, tx); else el.value = tx; el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: tx })); el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: tx })); el.dispatchEvent(new Event('change', { bubbles: true })); return true; }, sel2, String(text)).catch(() => false);
}

// ---- live view (he solves captchas / logins himself by tapping on a live Chromium frame) ----
// Pin: once he is tapping the live view, the view stays on that page for two minutes so another
// job's live_view call cannot pull the frame out from under his finger.
const LIVE_PIN_MS = 120000;
export async function liveOpen(sid = 'chat', url = '') {
  const pin = globalThis.__LIVEPIN;
  if (pin && pin.sid !== sid && Date.now() - pin.t < LIVE_PIN_MS) {
    console.log('live view pinned to ' + pin.sid + ', ignoring live_view from ' + sid + ' for now');
    const S2 = sessions.get(pin.sid); if (S2 && S2.page && !S2.dead) return S2.page.url();
  }
  let S = sessions.get(sid);
  const cur = S?.page?.url?.() || S?.url || '';
  if (!(S && S.engine === 'chromium' && !S.dead)) { S = await sess(sid, 'chromium'); const u = url || cur; if (/^https?:/.test(u)) await withChrome(() => S.page.goto(u, { waitUntil: 'load', timeout: 30000 }).catch(() => {})); }
  else if (url) await withChrome(() => S.page.goto(url, { waitUntil: 'load', timeout: 30000 }).catch(() => {}));
  globalThis.__LIVESID = sid; globalThis.__LIVEVIEW_AT = Date.now(); dropFrameCache(); return S.page.url();
}
const livePage = () => { const S = sessions.get(globalThis.__LIVESID || 'chat'); return S && S.engine === 'chromium' && !S.dead ? S.page : null; };
// The URL the live view is showing right now, so a job started after his tap knows which page he
// was on instead of opening a fresh browser on about:blank.
export function liveWhere() { const p = livePage(); try { return p ? p.url() : ''; } catch { return ''; } }
// One capture at a time, reused for a short window: the phone polls faster than a screenshot takes,
// and queueing captures is what made taps sit behind a backlog of frames.
const frameCache = { buf: null, t: 0, busy: false, fails: 0 };
export function dropFrameCache() { frameCache.buf = null; frameCache.t = 0; }
export const liveSize = () => (globalThis.__VP || { vw: 720, vh: 1200 });
export const frameAge = () => Date.now() - (frameCache.t || 0);
export async function liveFrame(force) {
  const p = livePage(); if (!p) return frameCache.buf || null;
  const now = Date.now();
  if (!force && frameCache.buf && now - frameCache.t < 550) return frameCache.buf;
  if (frameCache.busy) return frameCache.buf || null;
  frameCache.busy = true;
  try {
    // the human check sits in a Cloudflare iframe; if it is off screen or half out of the frame,
    // bring it to the middle before he ever sees the picture, so his first tap lands on it
    if (!liveFrame.wt || now - liveFrame.wt > 4000) {
      liveFrame.wt = now;
      await p.evaluate(() => {
        const w = [...document.querySelectorAll('iframe')].find((f) => /challenges\.cloudflare\.com|turnstile|hcaptcha|recaptcha/i.test(f.src || ''));
        if (!w) return;
        // The widget needs 300x65. Sites that style its container narrower clip the box and the text,
        // and a clipped box is a tap he cannot aim at, so give it its real size and stop the parents clipping.
        const r0 = w.getBoundingClientRect();
        if (r0.width < 290 || r0.height < 60) {
          w.style.width = '300px'; w.style.height = '65px'; w.style.minWidth = '300px'; w.style.minHeight = '65px'; w.style.maxWidth = 'none';
          let e = w.parentElement;
          for (let i = 0; i < 4 && e; i++, e = e.parentElement) { const cs = getComputedStyle(e); if (cs.overflow !== 'visible') e.style.overflow = 'visible'; }
        }
        const r = w.getBoundingClientRect();
        if (r.top < 40 || r.bottom > innerHeight - 40 || r.left < 0 || r.right > innerWidth) w.scrollIntoView({ block: 'center', inline: 'center' });
      }).catch(() => {});
    }
    const b = await p.screenshot({ type: 'jpeg', quality: 55 }); frameCache.buf = b; frameCache.t = Date.now(); frameCache.fails = 0; return b; }
  catch (e) {
    // a failed capture must never blank his view: keep showing the last good frame, and after a few
    // failures in a row reload the page, because that is what recovers a stuck renderer.
    frameCache.fails++;
    if (frameCache.fails === 1) console.log('live frame capture failed: ' + String(e.message).slice(0, 140));
    // A wedged page keeps answering with its old URL while every capture and every tap fails, which is
    // how he ends up tapping a picture of a page that has moved. Rebuild the session instead of reloading it.
    if (frameCache.fails >= 2) {
      frameCache.fails = 0;
      const sid = globalThis.__LIVESID || 'chat';
      const S = sessions.get(sid);
      const last = (S && (S.lastUrl || S.url)) || '';
      console.log('live frame failed twice, rebuilding the live session on ' + last);
      try { await withLive(() => S && S.page ? S.page.close() : null); } catch {}
      sessions.delete(sid);
      withLive(async () => {
        const S2 = await sess(sid, 'chromium');
        globalThis.__LIVESID = sid;
        if (/^https?:/.test(last)) { S2.lastUrl = last; await S2.page.goto(last, { waitUntil: 'load', timeout: 30000 }).catch(() => {}); }
        dropFrameCache();
      }).catch(() => {});
    }
    return frameCache.buf || null;
  }
  finally { frameCache.busy = false; }
}
export async function liveAct(kind, a) {
  const p = livePage(); if (!p) return 'no live page';
  return await withLive(async () => {
    // the focused element, looking through open shadow roots (Google puts its inputs in one)
    const focusInfo = () => p.evaluate(() => {
      let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement;
      return { tag: (el && el.tagName) || '', type: (el && el.type) || '', id: (el && el.id) || '', aria: (el && el.getAttribute && el.getAttribute('aria-label')) || '', name: (el && el.name) || '', value: el && typeof el.value === 'string' ? el.value : '' };
    }).catch(() => ({ tag: '', value: '' }));
    // every visible, editable field on the page, shadow roots included, with its centre point
    const fields = () => p.evaluate(() => {
      const out = [];
      const walk = (root) => {
        for (const el of root.querySelectorAll('input,textarea,[contenteditable="true"]')) {
          const r = el.getBoundingClientRect(); const st = getComputedStyle(el);
          if (r.width > 4 && r.height > 4 && st.visibility !== 'hidden' && st.display !== 'none' && !el.disabled && !el.readOnly && el.type !== 'hidden') out.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, tag: el.tagName, type: el.type || '', aria: el.getAttribute('aria-label') || '', name: el.name || '' });
        }
        for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot);
      };
      walk(document); return out;
    }).catch(() => []);
    // the field a person would mean: the one under the last tap, else the nearest one to it
    const pick = (cs) => { const L = globalThis.__LIVEPOS; if (!L || !cs.length) return cs[0]; let best = cs[0], bd = Infinity; for (const c of cs) { const d = (c.x - L.x) ** 2 + (c.y - L.y) ** 2; if (d < bd) { bd = d; best = c; } } return best; };
    if (kind === 'click') {
      const VP2 = globalThis.__VP || { vw: 720, vh: 1200 };
      let x = Math.max(0, Math.min(VP2.vw - 1, Number(a.x))), y = Math.max(0, Math.min(VP2.vh - 1, Number(a.y)));
      globalThis.__LIVEPOS = { x, y };
      // A finger on a phone lands a few pixels off. If the point is not on something a person can press,
      // snap to the nearest pressable thing within 28px and say so, instead of dropping the tap on nothing.
      let snap = null;
      try {
        snap = await p.evaluate(([x0, y0]) => {
          const pressable = (e) => e && e.closest && e.closest('button,a,input,label,select,textarea,iframe,[role=button],[role=checkbox],summary');
          const hit = document.elementFromPoint(x0, y0);
          if (pressable(hit)) return null;
          const all = [...document.querySelectorAll('button,a,input,label,select,textarea,iframe,[role=button],[role=checkbox],summary')];
          let best = null, bd = 28;
          for (const e of all) {
            const r = e.getBoundingClientRect(); const st = getComputedStyle(e);
            if (r.width < 4 || r.height < 4 || st.visibility === 'hidden' || st.display === 'none') continue;
            const dx = Math.max(r.left - x0, 0, x0 - r.right), dy = Math.max(r.top - y0, 0, y0 - r.bottom);
            const d = Math.hypot(dx, dy);
            if (d < bd) { bd = d; best = { x: r.left + r.width / 2, y: r.top + r.height / 2, tag: e.tagName + (e.id ? '#' + e.id : '') + (e.getAttribute('aria-label') ? '[' + e.getAttribute('aria-label') + ']' : ''), d: Math.round(d) }; }
          }
          return best;
        }, [x, y]).catch(() => null);
      } catch {}
      if (snap && Number.isFinite(snap.x)) { x = Math.round(snap.x); y = Math.round(snap.y); globalThis.__LIVEPOS = { x, y }; }
      globalThis.__LIVEPIN = { sid: globalThis.__LIVESID || 'chat', t: Date.now() };
      dropFrameCache();
      // what is actually under the tap, before it lands (an iframe means the widget owns the point)
      const T0 = Date.now(); const marks = {};
      const under = await p.evaluate(([x, y]) => { const el = document.elementFromPoint(x, y); return el ? { tag: el.tagName, type: el.type || '', id: el.id || '', aria: (el.getAttribute && el.getAttribute('aria-label')) || '', frame: el.tagName === 'IFRAME' } : null; }, [x, y]).catch(() => null);
      marks.under = Date.now() - T0;
      // a real press and release through the browser input path, human paced
      // Raw CDP input, fired in order without waiting on each acknowledgement: this is the browser's
      // own input path, and the high level mouse helpers here were taking 30s per tap.
      let how = 'cdp';
      try {
        if (!p.__cdp) p.__cdp = await p.createCDPSession();
        const send = (o) => p.__cdp.send('Input.dispatchMouseEvent', o).catch(() => {});
        send({ type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
        send({ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
        send({ type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
      } catch (e) { how = 'fallback'; await p.mouse.click(x, y).catch(() => {}); }
      marks.move = Date.now() - T0;
      await new Promise((r) => setTimeout(r, 700));
      const after = await p.evaluate(() => ({ url: location.href, text: String((document.body && document.body.innerText) || '').replace(/\s+/g, ' ').trim().slice(0, 260) })).catch(() => ({ url: p.url(), text: '' }));
      marks.after = Date.now() - T0;
      return JSON.stringify({ tap: { x, y }, on: under, snap, url: after.url, page: after.text, how, ms: marks });
    }
    else if (kind === 'type') {
      const text = String(a.text || '').slice(0, 500);
      const isField = (f) => f.tag === 'INPUT' || f.tag === 'TEXTAREA' || f.tag === 'DIV';
      let fi = await focusInfo();
      if (!isField(fi)) {
        const cs = await fields();
        if (!cs.length) return 'error: is page par koi text field nahi mila, isliye kuch type nahi hua.';
        const t = pick(cs);
        await p.mouse.click(t.x, t.y); await new Promise((r) => setTimeout(r, 250)); fi = await focusInfo();
        if (!isField(fi)) return 'error: field mil gaya par focus nahi hua (tap ' + Math.round(t.x) + ',' + Math.round(t.y) + ' par laga, focus ' + (fi.tag || 'none') + ' par hai). Kuch type nahi hua.';
      }
      if (a.clear) { await p.keyboard.press('Control+A'); await p.keyboard.press('Backspace'); await new Promise((r) => setTimeout(r, 120)); fi = await focusInfo(); }
      const before = fi.value || '';
      await cdpKeys(p, text);
      if (a.enter) await p.keyboard.press('Enter');
      await new Promise((r) => setTimeout(r, 350));
      let fi2 = await focusInfo(); let after = fi2.value || '';
      if (after === before) { try { await p.__cdp.send('Input.insertText', { text }); } catch {} await new Promise((r) => setTimeout(r, 250)); fi2 = await focusInfo(); after = fi2.value || ''; }
      if (after === before) {
        // one clean retry: click the real field first, then type through the keyboard again
        const cs = await fields();
        if (cs.length) { const t = pick(cs); globalThis.__LIVEPOS = { x: t.x, y: t.y }; await p.mouse.click(t.x, t.y); await new Promise((r) => setTimeout(r, 300)); await cdpKeys(p, text); if (a.enter) await p.keyboard.press('Enter'); await new Promise((r) => setTimeout(r, 400)); fi2 = await focusInfo(); after = fi2.value || ''; }
      }
      const masked = fi2.type === 'password';
      if (after === before) return 'error: type kiya par field khaali hai (focus: ' + (fi2.tag || 'none') + (fi2.aria ? ' aria=' + fi2.aria : '') + '). Input ne keystroke nahi liya, kuch submit nahi hua.';
      return p.url() + '\nfocused: ' + (fi2.tag || '?') + (fi2.aria ? ' aria=' + fi2.aria : '') + '\nvalue now: ' + (masked ? 'masked (' + after.length + ' chars)' : after.slice(0, 80));
    }
    else if (kind === 'key') { await p.keyboard.press(String(a.key).slice(0, 20)); }
    else if (kind === 'scroll') { await p.mouse.wheel({ deltaY: Number(a.dy) || 400 }); }
    else if (kind === 'goto') { if (/^https?:/.test(a.url)) { const S2 = sessions.get(globalThis.__LIVESID || 'chat'); if (S2) S2.lastUrl = a.url; await p.goto(a.url, { waitUntil: 'load', timeout: 30000 }).catch(() => {}); } }
    else if (kind === 'js') {
      // diagnostics only: read what the page's own browser reports (fingerprint checks, DOM questions)
      const src = String(a.expr || '').slice(0, 2000);
      const out = await p.evaluate((s2) => { try { const r = eval(s2); return typeof r === 'string' ? r : JSON.stringify(r); } catch (e) { return 'error ' + e.message; } }, src).catch((e) => 'error ' + e.message);
      return String(out).slice(0, 4000);
    }
    else if (kind === 'probe') {
      const sel = String(a.selector || 'a');
      return JSON.stringify(await p.evaluate((s2) => {
        const hits = [];
        const walk = (root, depth) => {
          let el = null; try { el = root.querySelector(s2); } catch (e) { return; }
          if (el) { const r = el.getBoundingClientRect(); hits.push({ depth: depth, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), w: Math.round(r.width), h: Math.round(r.height), text: String(el.innerText || el.value || '').slice(0, 30), tag: el.tagName }); return; }
          for (const e of root.querySelectorAll('*')) if (e.shadowRoot && depth < 6) walk(e.shadowRoot, depth + 1);
        };
        walk(document, 0);
        return { found: hits.length > 0, inShadow: hits.some((h) => h.depth > 0), hits: hits.slice(0, 3), vw: innerWidth, vh: innerHeight };
      }, sel).catch((e) => 'error ' + e.message));
    }
    return p.url();
  });
}

// ---- browsing guard: no per-task action cap, only a runaway guard so a stuck loop cannot spin forever ----
const budget = new Map();
const BROWSER_GUARD_ACTIONS = 400;
const BROWSER_GUARD_MS = 45 * 60 * 1000;
export function resetBrowserBudget(sid = 'chat') { budget.set(sid, { n: 0, t0: Date.now() }); return 0; }
function budgetHit(sid) { const b = budget.get(sid) || { n: 0, t0: Date.now() }; budget.set(sid, b); b.n++; return b.n > BROWSER_GUARD_ACTIONS || (Date.now() - b.t0) > BROWSER_GUARD_MS; }
const stripHtml = (h) => h.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>|<svg[\s\S]*?<\/svg>/gi, ' ').replace(/<\/(p|div|li|h[1-6]|tr|section|article)>/gi, '\n').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
async function lookFetch(url, ms = 20000) {
  const t0 = Date.now();
  try {
    const r = await fetch(url, { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36', accept: 'text/html,application/xhtml+xml,*/*' }, signal: AbortSignal.timeout(ms) });
    const body = await r.text();
    return { status: r.status, url: r.url, title: (body.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '', text: stripHtml(body), links: [...body.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]{0,120}?)<\/a>/gi)].map((m) => { let h = m[1]; try { h = new URL(h, r.url).href; } catch {} return { href: h, text: stripHtml(m[2]).slice(0, 60) }; }), ms: Date.now() - t0 };
  } catch (e) { return { err: String(e.message).slice(0, 120), ms: Date.now() - t0 }; }
}
export async function browseLook(a = {}) {
  const t0 = Date.now(); let u = String(a.url || ''); if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  let host; try { host = new URL(u).hostname; } catch { return 'error: bad url'; }
  if (BAD.test(host)) return 'refused: private address';
  const follow = Math.max(0, Math.min(Number(a.follow ?? 2), 4));
  const main = await lookFetch(u);
  if (main.err) return 'error opening ' + u + ': ' + main.err;
  const out = [];
  out.push(`look ${u}\nstatus ${main.status} | ${main.ms}ms | final ${main.url}\ntitle ${String(main.title).trim().slice(0, 120)}`);
  out.push('text:\n' + main.text.slice(0, Math.max(400, Math.min(Number(a.chars) || 2200, 5000))));
  const seen = new Set(); const picks = [];
  const junk = /(login|signin|sign-in|signup|sign-up|register|privacy|terms|cookie|policy|cart|checkout|account|logout|share|mailto:|tel:|javascript:)/i;
  for (const l of main.links) { if (picks.length >= 12) break; let x; try { x = new URL(l.href); } catch { continue; } if (!/^https?:/.test(x.protocol)) continue; if (x.hostname !== host) continue; if (junk.test(x.pathname + ' ' + l.text)) continue; if (x.href === main.url) continue; if (seen.has(x.href)) continue; seen.add(x.href); picks.push({ href: x.href, text: l.text || x.pathname }); }
  out.push(`links on the page (${picks.length}):\n` + (picks.slice(0, 12).map((p, i) => `${i + 1}. ${p.text} -> ${p.href}`).join('\n') || '(none found)'));
  const followed = [];
  for (const p of picks) { if (followed.length >= follow) break; if (Date.now() - t0 > 40000) { followed.push('(stopped following links: time budget)'); break; } const r = await lookFetch(p.href, 15000); followed.push(r.err ? `[${p.href}] error ${r.err}` : `[${p.href}] ${r.status} "${String(r.title || '').trim().slice(0, 80)}"\n${r.text.slice(0, 700)}`); }
  if (followed.length) out.push('followed ' + followed.length + ' link(s):\n' + followed.join('\n---\n'));
  out.push(`(done in ${((Date.now() - t0) / 1000).toFixed(1)}s. Use what is here. If he asked you to explore, keep going with browser_open / browser_scroll / browser_click as far as the task needs; if he asked for one thing, come back with it.)`);
  return out.join('\n\n').slice(0, 9000);
}

// One call, many steps: the fast path for forms. Every step still goes through browserTool,
// so engine fallback, the runaway guard and the per-action timeout all apply exactly as before.

// A short, honest accessibility read of a page: what is missing, in counts, plus the first few names.
// Pure, so a test can feed it a page snapshot and check the wording.
export function a11yReport(f) {
  if (!f) return 'error: no page data to audit';
  const issues = [];
  if (!f.lang) issues.push('the page does not say which language it is in (no lang attribute)');
  if (!f.h1_count) issues.push('no h1 heading');
  if (f.h1_count > 1) issues.push(f.h1_count + ' h1 headings (a page should have one)');
  if (f.images_no_alt) issues.push(f.images_no_alt + ' of ' + f.images + ' images have no alt text');
  if (f.inputs_no_label) issues.push(f.inputs_no_label + ' form fields have no label');
  if (f.buttons_no_text) issues.push(f.buttons_no_text + ' buttons have no text to read out');
  if (f.links_no_text) issues.push(f.links_no_text + ' links have no text to read out');
  if (f.duplicate_ids && f.duplicate_ids.length) issues.push('duplicate ids: ' + f.duplicate_ids.slice(0, 5).join(', '));
  const skips = []; const order = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'];
  let last = 0; for (const h of f.headings || []) { const lvl = order.indexOf(h) + 1; if (last && lvl > last + 1) skips.push(order[last - 1] + ' to ' + h); last = lvl; }
  if (skips.length) issues.push('heading levels skipped: ' + skips.slice(0, 3).join(', '));
  const head = 'a11y ' + String(f.title || '').slice(0, 60) + ' (' + String(f.url || '').slice(0, 80) + '): ';
  if (!issues.length) return head + 'no problems found in these checks (' + (f.headings || []).length + ' headings, ' + f.images + ' images, lang ' + f.lang + ')';
  return head + issues.length + ' problem(s): ' + issues.join('; ');
}

async function browserFlow(a, ctx = {}) {
  const steps = Array.isArray(a.steps) ? a.steps.slice(0, 30) : [];
  if (!steps.length) return 'error: browser_flow needs steps: [{op:"open",url},{op:"fill",target,text},{op:"click",target},{op:"wait_text",text}]';
  const log = []; let final = '';
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i] || {}; const op = String(st.op || '').toLowerCase();
    const tag = 'step ' + (i + 1) + ' ' + (op || '?');
    let out = '';
    try {
      if (op === 'open' || op === 'goto') {
        // a flow that fills or clicks is a form flow: Chromium, always. The light engine has no form
        // fields, and one wasted pass per account is one account not created.
        const wantsForm = steps.some((x) => /^(fill|type|click|submit)$/i.test(String(x.op || '')));
        out = await browserTool('browser_open', { url: st.url, wait_s: st.wait_s, engine: st.engine || (wantsForm ? 'chromium' : undefined) }, ctx);
        // a captcha on the landing page gets its chance to clear itself, and if it does not the flow says
        // so by name here instead of failing later at a field that never appears
        if (a.captcha !== false) {
          try {
            const C = await import('./captcha.js');
            const S2 = sessions.get(ctx.sid || 'chat');
            const cr = await C.handle(S2 && S2.page, { timeout_s: Math.min(Number(st.captcha_timeout_s) || 25, 60) });
            if (cr.status !== 'none') { out += '\n' + C.describe(cr); if (cr.status === 'not read') out = 'error: ' + C.describe(cr); }
          } catch { /* the flow itself is what matters; a captcha check must never break it */ }
        }
      }
      else if (op === 'fill' || op === 'type') out = await browserTool('browser_type', { target: st.target, text: st.text, submit: !!st.submit }, ctx);
      else if (op === 'click') out = await browserTool('browser_click', { target: st.target }, ctx);
      else if (op === 'read') out = await browserTool('browser_read', {}, ctx);
      else if (op === 'wait') { const ms = Math.min(Number(st.ms) || 2000, 20000); await new Promise((r) => setTimeout(r, ms)); out = 'waited ' + ms + 'ms'; }
      else if (op === 'wait_text' || op === 'wait_for') {
        const want = String(st.text || ''); const until = Date.now() + Math.min((Number(st.timeout_s) || 30) * 1000, 90000); let seen = false;
        while (Date.now() < until) { const r = await browserTool('browser_read', {}, ctx); if (String(r).toLowerCase().includes(want.toLowerCase())) { seen = true; out = 'found "' + want.slice(0, 60) + '"'; break; } await new Promise((x) => setTimeout(x, 1500)); }
        if (!seen) out = 'error: text not found: ' + want.slice(0, 80);
      } else if (op === 'submit') out = await browserTool('browser_type', { target: st.target || '', text: st.text || '', submit: true }, ctx);
      else out = 'error: unknown op "' + op + '". Use open, fill, click, wait, wait_text, read, submit.';
    } catch (e) { out = 'error: ' + String(e.message || e).slice(0, 200); }
    const failed = typeof out === 'string' && /^error:/.test(out);
    log.push(tag + (st.target ? ' [' + String(st.target).slice(0, 40) + ']' : '') + (st.url ? ' ' + String(st.url).slice(0, 80) : '') + ' -> ' + String(out).replace(/\s+/g, ' ').slice(0, 220));
    if (failed) return 'flow stopped at ' + tag + '\n' + log.join('\n');
    final = out;
  }
  const page = await browserTool('browser_read', {}, ctx).catch((e) => 'error: ' + e.message);
  return 'flow ok (' + steps.length + ' steps)\n' + log.join('\n') + '\n--- final page ---\n' + String(page).slice(0, 4000);
}

export async function browserTool(name, a, ctx = {}) {
  const sid = ctx.sid || 'chat';
  if (name === 'browser_flow') return browserFlow(a, ctx);
  if (name !== 'browser_screenshot' && budgetHit(sid)) return 'RUNAWAY GUARD hit (400 browser actions or 45 minutes in this one task), not a normal limit. Do not keep going in this turn: tell him in short Hinglish what you found, what is left, and that the rest can continue as a background job (start_job).';
  if (name === 'browser_screenshot' && a.selector) {
    const S = sessions.get(sid); const p0 = S && S.page;
    if (!p0) return 'error: no page open yet. Open one with browser_open first.';
    const el = await withChrome(() => p0.$(String(a.selector)));
    if (!el) return 'error: nothing on the page matches ' + String(a.selector).slice(0, 80);
    let buf = null;
    try { buf = await withChrome(() => el.screenshot({ type: 'png' })); } catch (e) { return 'error: could not screenshot that element: ' + String(e.message || e).slice(0, 120); }
    if (!buf || !buf.length) return 'error: the element screenshot came back empty';
    for (const f of ctx.images || []) await f(buf, 'element ' + String(a.selector).slice(0, 80));
    return 'element screenshot sent (' + buf.length + ' bytes) for ' + String(a.selector).slice(0, 80);
  }
  if (name === 'browser_screenshot') {
    const S = sessions.get(sid); const url = S?.page?.url?.() || S?.url || ''; let buf, note = '';
    let glog = []; if (S && S.engine === 'chromium' && !S.dead) { const g = await withChrome(() => goodShot(S.page, { full: a.full, url })); buf = g.buf; glog = g.log; }
    else { if (!/^https?:/.test(url)) return 'error: no page open yet'; note = ' (re-opened the same URL in Chromium; form state from the light browser is not copied)'; const g = await withChrome(async () => { const p = await newChromePage(); try { await p.goto(url, { waitUntil: 'load', timeout: 30000 }).catch(() => {}); return await goodShot(p, { full: a.full, url }); } finally { await p.close().catch(() => {}); } }); buf = g.buf; glog = g.log; }
    if (!buf) return 'screenshot NOT sent: no attempt passed the quality check. ' + glog.join(' | ') + '. Tell him honestly that you could not get a good screenshot.';
    for (const f of ctx.images || []) await f(buf, url.slice(0, 200));
    return `screenshot passed checks and was sent (${buf.length} bytes)${note}. ${glog.join(' | ')}`;
  }
  if (name === 'browser_profile') {
    const act = String(a.action || 'list').toLowerCase();
    const sid = String(a.sid || 'chat');
    if (act === 'export') { const r = await profileExport(sid); return r.error ? 'browser_profile: ' + r.error : 'profile exported: ' + r.file + ' (' + r.bytes + ' bytes, ' + r.cookies + ' cookies, ' + r.origins + ' origins)' + (r.note ? ' - ' + r.note : ''); }
    if (act === 'close') { const r = await profileClose(sid); return 'profile closed: ' + (r.closed ? 'yes' : 'there was no session "' + sid + '"') + (r.remaining.length ? '; still open: ' + r.remaining.join(', ') : '; nothing open now'); }
    const rows = profileList();
    return rows.length ? 'browser sessions:\n' + rows.map((r) => '- ' + r.sid + ' | ' + r.engine + ' | ' + (r.open ? 'open' : 'dead') + ' | ' + (r.url || '(no page)')).join('\n') : 'no browser sessions open';
  }
  if (name === 'browser_captcha') {
    const S0 = sessions.get(sid); const C = await import('./captcha.js');
    // the two real readers: the free farm's tesseract over a one-time signed link, then Arow's vision model
    let ocr = ctx.ocr, vision = ctx.vision;
    if (!ocr || !vision) {
      try {
        const farm = (await import('./farm.js')).farmTask;
        const describe = (await import('./tools3.js')).describeBuf;
        const root = process.env.HUB_WORK || process.cwd();
        ocr ||= async (buf) => { const r = await C.ocrWithFarm(buf, { root, farm }); if (!r.text && r.reason) lastOcrWhy = r.reason; return r.text; };
        vision ||= async (buf) => { const r = await C.ocrWithVision(buf, { describe }); if (!r.text && r.reason) lastOcrWhy = r.reason; return r.text; };
      } catch { /* no farm or no vision here: the handler still gives up by name */ }
    }
    var lastOcrWhy = '';
    const r = await C.handle(S0 && S0.page, { timeout_s: a.timeout_s, ocr, vision });
    if (r.status === 'not read' && lastOcrWhy) r.reason = (r.reason ? r.reason + '; ' : '') + lastOcrWhy;
    if (r.status === 'solved' && a.type_into) {
      const typed = await browserTool('browser_type', { target: a.type_into, text: r.text, submit: !!a.submit }, ctx);
      return C.describe(r) + '\ntyped into ' + String(a.type_into).slice(0, 60) + ': ' + String(typed).slice(0, 200);
    }
    return C.describe(r) + (r.status === 'solved' && !a.type_into ? '\n(read it, but no field was given: pass type_into to put it on the page)' : '');
  }
  if (name === 'browser_a11y') {
    const S0 = sessions.get(sid); const p0 = S0 && S0.page;
    if (!p0) return 'error: no page open yet. Open one with browser_open first.';
    const found = await withChrome(() => p0.evaluate(() => {
      const q = (sel) => [...document.querySelectorAll(sel)];
      const txt = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || '').trim();
      return { url: location.href, title: document.title, lang: document.documentElement.getAttribute('lang') || '', images_no_alt: q('img:not([alt])').length, images: q('img').length, inputs_no_label: q('input:not([type=hidden]):not([aria-label]):not([aria-labelledby])').filter((i) => !i.labels || !i.labels.length).length, buttons_no_text: q('button,[role=button]').filter((b) => !txt(b)).length, links_no_text: q('a').filter((a) => !txt(a) && !a.querySelector('img[alt]')).length, headings: q('h1,h2,h3,h4,h5,h6').map((h) => h.tagName), h1_count: q('h1').length, duplicate_ids: (() => { const seen = new Set(), dup = new Set(); for (const e of q('[id]')) { if (seen.has(e.id)) dup.add(e.id); seen.add(e.id); } return [...dup].slice(0, 10); })() };
    })).catch((e) => ({ err: String(e.message || e).slice(0, 120) }));
    if (found && found.err) return 'error: could not audit the page: ' + found.err;
    return a11yReport(found);
  }
  let S = await sess(sid, (name === 'browser_open' && a.engine === 'chromium') ? 'chromium' : undefined); let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const run = () => withActTimeout(act(S, name, a), name, a);
      let out = S.engine === 'chromium' ? await withChrome(run) : await run();
      if (S.engine === 'obscura' && /^error:/.test(out) && name !== 'browser_open') throw new Error(out);
      // the page's own facts, read from the live page at this moment: url, title and a content hash.
      // A reply that states a title or a URL no tool returned is caught against this.
      if (typeof out === 'string' && !/^error:/.test(out) && S && S.page && S.engine === 'chromium') {
        try {
          const f = await withChrome(() => S.page.evaluate(() => {
            const t = document.body ? String(document.body.innerText || '').slice(0, 4000) : '';
            let h = 5381; for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
            return { url: location.href, title: document.title, hash: h.toString(16).padStart(8, '0'), len: t.length };
          }));
          out += '\n[page] url=' + String(f.url).slice(0, 200) + ' title=' + String(f.title).slice(0, 120) + ' hash=' + f.hash + ' len=' + f.len;
        } catch {}
      }
      return out;
    } catch (e) {
      lastErr = e; if (S.engine !== 'obscura') break;
      const last = S.url || S.lastUrl; S = await sess(sid, 'chromium'); S.note = '(fell back to Chromium: ' + String(e.message).slice(0, 60) + ')';
      if (name !== 'browser_open' && last) { try { await withChrome(() => S.page.goto(last, { waitUntil: 'networkidle2', timeout: 30000 })); } catch {} }
    }
  }
  return 'error: ' + String(lastErr?.message || lastErr).slice(0, 200);
}
export async function obscuraFetch(a) {
  const exe = OBSX(); if (!fs.existsSync(exe)) return 'error: obscura not installed yet, try again in a minute';
  let u = String(a.url || ''); if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  const dump = ['text', 'html', 'links', 'markdown'].includes(a.dump) ? a.dump : 'text';
  return await new Promise((res) => execFile(exe, ['fetch', '--dump', dump, '--wait', '4', u], { timeout: 45000, maxBuffer: 2 << 20 }, (e, so, se) => res(e && !so ? 'error: ' + String(se || e.message).slice(0, 300) : String(so).slice(0, 6000))));
}
export const BROWSER_TOOLS = [
  { name: 'obscura_fetch', description: 'Quick one-shot read of a URL with JavaScript rendering (Obscura): text/markdown/links/html. No state, no clicking.', parameters: { type: 'object', properties: { url: { type: 'string' }, dump: { type: 'string', description: 'text|markdown|links|html' } }, required: ['url'] } },
  { name: 'browse_look', description: 'LOOK AT A SITE in one call: opens the page, returns title, readable text and useful links, and follows the top 2-3 links itself. Use this first whenever he says look at or check this site. follow = links to open (0-4, default 2). It is a quick look; for deeper exploring (scroll, click, more pages) use the browser_ tools as much as the task needs.', parameters: { type: 'object', properties: { url: { type: 'string' }, follow: { type: 'number' }, chars: { type: 'number' } }, required: ['url'] } },
  { name: 'browser_open', description: 'Open a URL in YOUR browser session (default engine: Obscura, light, JavaScript works; automatically falls back to Chromium if Obscura fails). Returns visible text and numbered clickable elements. Each job has its own session.', parameters: { type: 'object', properties: { url: { type: 'string' }, wait_s: { type: 'number', description: 'optional extra seconds to wait for slow JS apps (max 20)' }, engine: { type: 'string', description: "optional 'chromium' to use the Chromium engine (goes through the owner's phone IP when paired)" } }, required: ['url'] } },
  { name: 'browser_read', description: 'Re-read the current page of your browser session (text and numbered elements).', parameters: { type: 'object', properties: {} } },
  { name: 'browser_click', description: 'Click an element by its number from the last browser view (or visible text / CSS selector).', parameters: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] } },
  { name: 'browser_type', description: 'Type into an input by number or CSS selector. submit=true submits the form afterwards. Only fake or user-approved data, never real passwords unless he gave them.', parameters: { type: 'object', properties: { target: { type: 'string' }, text: { type: 'string' }, submit: { type: 'boolean' } }, required: ['target', 'text'] } },
  { name: 'browser_flow', description: 'DO A WHOLE FORM IN ONE CALL: an ordered list of steps run in one browser session, so a signup or login takes 1 call instead of 15. steps: [{op:"open",url}|{op:"fill",target,text,submit}|{op:"click",target}|{op:"wait",ms}|{op:"wait_text",text,timeout_s}|{op:"read"}|{op:"submit",target}]. target is an element number from the last read, visible text, or a CSS selector. Returns what matched at every step and the final page, or a clean error naming the step that failed. Same real Chrome, persistent profile, human typing.', parameters: { type: 'object', properties: { steps: { type: 'array', items: { type: 'object' } } }, required: ['steps'] } },
  { name: 'browser_screenshot', description: 'Screenshot the current page with Chromium (proper fonts incl. Hindi) and send it to him in chat. full=true for the whole page; selector=\'#id or css\' for one element only.', parameters: { type: 'object', properties: { full: { type: 'boolean' } } } },
  { name: 'browser_captcha', description: 'Handle a captcha on the page you already have open: notice it (turnstile, reCAPTCHA, hCaptcha, Arkose, image or text captcha), give it a real chance to clear itself, read the answer from a screenshot (farm OCR, then a vision model), and say "captcha not read (<kind>)" if it cannot. Give type_into (the answer field selector) to put the answer on the page, submit=true to send it.', parameters: { type: 'object', properties: { type_into: { type: 'string' }, submit: { type: 'boolean' }, timeout_s: { type: 'number' } }, required: [] } },
  { name: 'browser_profile', description: 'The browser session itself: action=list shows the open sessions (engine, url), action=export writes the session\'s cookies and storage state to a file under data/profiles (a real copy you can name, not a guess), action=close shuts that session and frees its memory. sid defaults to the chat session.', parameters: { type: 'object', properties: { action: { type: 'string', description: 'list | export | close' }, sid: { type: 'string' } }, required: ['action'] } },
  { name: 'browser_a11y', description: 'Check the open page for the accessibility problems that are cheap to find: missing alt text, unlabelled fields, buttons and links with nothing to read out, heading order, duplicate ids, missing lang. Returns counts and the first few names.', parameters: { type: 'object', properties: {}, required: [] } },
  { name: 'tabs', description: 'Several pages at once in one browser session. action=list shows them, new opens one (give it a name and optionally a url and it becomes the active tab), switch makes another active, close shuts one. Everything else then acts on the active tab.', parameters: { type: 'object', properties: { action: { type: 'string', description: 'list, new, switch or close' }, name: { type: 'string' }, url: { type: 'string' } }, required: ['action'] } },
  { name: 'upload_file_to_page', description: 'Attach a file from the work dir to a file input on the page, without an OS dialog. Give the input selector (default input[type=file]); submit=true submits its form.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'file in the work dir' }, selector: { type: 'string' }, submit: { type: 'boolean' } }, required: ['path'] } },
].map((t) => ({ type: 'function', function: t }));
export const runChrome = withChrome;
export const openChromePage = newChromePage;
