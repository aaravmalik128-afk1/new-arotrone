// Devtools-style inspection, session (cookie) save/load, and passive bug hunting on the owner's own sites. No bypass, no captcha solving, no attack traffic: plain GET/HEAD requests.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { runChrome, openChromePage, openChromeBrowser, browserMode } from './browser.js';
const DATA = path.join(process.env.HUB_DATA || '/home/container/data', 'sessions');
const OWN = ['studybull.qd.je', 'rojgar.qd.je', 'rojgarpro.cc.cd', 'rojgarproadmin.cc.cd', 'spideystudy.cc.cd', 'studyzombie.eu.cc', 'studyzombieadmin.eu.cc', 'bistroy.eu.cc', 'botspanel.eu.cc', 'botspanel.dynv6.net', 'example-org.github.io', 'localhost'];
const ownHost = (h) => OWN.some((d) => h === d || h.endsWith('.' + d)) || (process.env.HUB_OWN_SITES || '').split(',').filter(Boolean).some((d) => h === d || h.endsWith('.' + d));
const key = () => crypto.createHash('sha256').update('sess|' + (globalThis.__HUBKEYS?.webtoken || 'x')).digest();
const enc = (o) => { const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', key(), iv); const b = Buffer.concat([c.update(JSON.stringify(o), 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), b]); };
const dec = (buf) => { const d = crypto.createDecipheriv('aes-256-gcm', key(), buf.subarray(0, 12)); d.setAuthTag(buf.subarray(12, 28)); return JSON.parse(Buffer.concat([d.update(buf.subarray(28)), d.final()]).toString('utf8')); };
const sname = (n) => String(n || 'default').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40) || 'default';
const redact = (u) => { try { const x = new URL(u); return x.origin + x.pathname.slice(0, 80) + (x.search ? '?…' : ''); } catch { return String(u).slice(0, 90); } };
const okUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && !/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(x.hostname) && !/^172\.(1[6-9]|2\d|3[01])\./.test(x.hostname); } catch { return false; } };
async function withPage(fn) { return runChrome(async () => { const p = await openChromePage(); try { return await fn(p); } finally { try { await p.close(); } catch {} } }); }
async function cdpCookies(p) { const c = await p.createCDPSession(); const r = await c.send('Network.getAllCookies'); return r.cookies || []; }
async function collect(p, url, { cookies, mobile } = {}) {
  const log = { req: [], fail: [], cons: [], errs: [], main: null };
  if (cookies?.length) { const c = await p.createCDPSession(); await c.send('Network.enable'); await c.send('Network.setCookies', { cookies: cookies.map((k) => ({ name: k.name, value: k.value, domain: k.domain, path: k.path || '/', secure: !!k.secure, httpOnly: !!k.httpOnly, expires: k.expires > 0 ? k.expires : undefined })) }); }
  if (mobile) await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true }); else await p.setViewport({ width: 1280, height: 800 });
  p.on('response', (r) => { const rq = r.request(); const t = rq.resourceType(); log.req.push({ m: rq.method(), s: r.status(), t, u: r.url(), h: t === 'document' && !log.main ? r.headers() : null }); if (t === 'document' && !log.main) log.main = { status: r.status(), headers: r.headers() }; });
  p.on('requestfailed', (r) => log.fail.push({ u: r.url(), e: r.failure()?.errorText || '?' }));
  p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') log.cons.push(m.type() + ': ' + m.text().slice(0, 140)); });
  p.on('pageerror', (e) => log.errs.push(String(e.message || e).slice(0, 140)));
  const t0 = Date.now(); let nav = null; try { nav = await p.goto(url, { waitUntil: 'networkidle2', timeout: 35000 }); } catch (e) { log.navErr = String(e.message).slice(0, 100); }
  log.ms = Date.now() - t0; log.final = p.url(); return log;
}
async function siteInspect(a) {
  if (!okUrl(a.url)) return 'error: need a public http(s) url';
  const host = new URL(a.url).hostname; let cookies = null, used = '';
  if (a.session) { try { const s = dec(fs.readFileSync(path.join(DATA, sname(a.session) + '.json.enc'))); cookies = s.cookies.filter((c) => host === c.domain.replace(/^\./, '') || host.endsWith('.' + c.domain.replace(/^\./, ''))); used = ` using saved session "${sname(a.session)}" (${cookies.length} cookies applied)`; } catch (e) { return 'error: session not found or unreadable: ' + String(e.message).slice(0, 60); } }
  return withPage(async (p) => {
    const L = await collect(p, a.url, { cookies });
    const info = await p.evaluate(() => ({ title: document.title, forms: document.forms.length, links: document.links.length, imgs: document.images.length, ls: Object.keys(localStorage).length, ss: Object.keys(sessionStorage).length, scripts: document.scripts.length })).catch(() => ({}));
    const ck = (await cdpCookies(p).catch(() => [])).filter((c) => { const d = c.domain.replace(/^\./, ''); return host === d || host.endsWith('.' + d); });
    const by = {}; for (const r of L.req) by[r.t] = (by[r.t] || 0) + 1;
    const api = L.req.filter((r) => /xhr|fetch/.test(r.t)).slice(0, 25).map((r) => `${r.m} ${r.s} ${redact(r.u)}`);
    const bad = L.req.filter((r) => r.s >= 400).slice(0, 10).map((r) => `${r.s} ${redact(r.u)}`);
    return `inspect ${redact(a.url)}${used}\nfinal: ${redact(L.final)} | main status ${L.main?.status ?? '?'} | load ${L.ms} ms${L.navErr ? ' | nav error ' + L.navErr : ''}\ntitle: ${(info.title || '').slice(0, 100)}\nrequests ${L.req.length} (${Object.entries(by).map(([k, v]) => k + ' ' + v).join(', ')}); failed ${L.fail.length}; 4xx/5xx ${bad.length}\ncookies on page: ${ck.length} (names only: ${ck.slice(0, 12).map((c) => c.name).join(', ')}); localStorage keys ${info.ls}; sessionStorage keys ${info.ss}\nforms ${info.forms}, links ${info.links}, images ${info.imgs}, scripts ${info.scripts}\nconsole errors/warnings ${L.cons.length}, page errors ${L.errs.length}${L.cons.length ? '\n- ' + L.cons.slice(0, 6).join('\n- ') : ''}${L.errs.length ? '\n- ' + L.errs.slice(0, 4).join('\n- ') : ''}\nAPI calls (xhr/fetch, query values hidden): ${api.length}${api.length ? '\n' + api.join('\n') : ''}${bad.length ? '\nbad responses:\n' + bad.join('\n') : ''}`;
  });
}
async function bugHunt(a) {
  if (!okUrl(a.url)) return 'error: need a public http(s) url';
  const u = new URL(a.url); if (!ownHost(u.hostname)) return `refused: ${u.hostname} is not on the list of his own sites. Bug hunting only runs on his own sites (${OWN.slice(0, 6).join(', ')} and subdomains).`;
  const issues = [];
  const res = await withPage(async (p) => {
    const L = await collect(p, a.url, {});
    const H = L.main?.headers || {}; const need = [['content-security-policy', 'CSP'], ['x-frame-options', 'X-Frame-Options (or CSP frame-ancestors)'], ['x-content-type-options', 'X-Content-Type-Options'], ['strict-transport-security', 'HSTS'], ['referrer-policy', 'Referrer-Policy']];
    for (const [h, n] of need) if (!H[h]) issues.push(['low', 'missing header ' + n]);
    if (L.navErr) issues.push(['high', 'navigation error: ' + L.navErr]);
    if (L.main && L.main.status >= 400) issues.push(['high', 'main document status ' + L.main.status]);
    for (const r of L.req.filter((x) => x.s >= 400).slice(0, 15)) issues.push([r.s >= 500 ? 'high' : 'med', `${r.s} on ${redact(r.u)}`]);
    for (const f of L.fail.slice(0, 10)) issues.push(['med', `request failed (${f.e}): ${redact(f.u)}`]);
    for (const c of L.cons.slice(0, 10)) issues.push(['med', 'console ' + c]);
    for (const e of L.errs.slice(0, 5)) issues.push(['high', 'page error: ' + e]);
    if (u.protocol === 'https:') for (const r of L.req.filter((x) => x.u.startsWith('http:')).slice(0, 5)) issues.push(['med', 'mixed content: ' + redact(r.u)]);
    if (L.ms > 6000) issues.push(['med', `slow load ${L.ms} ms`]);
    const dom = await p.evaluate(() => { const q = (s) => [...document.querySelectorAll(s)]; return { noAlt: q('img:not([alt])').length, lang: !!document.documentElement.lang, viewport: !!document.querySelector('meta[name=viewport]'), desc: !!document.querySelector('meta[name=description]'), title: document.title.trim().length, noLabel: q('input:not([type=hidden]):not([type=submit]):not([type=button])').filter((i) => !i.labels?.length && !i.getAttribute('aria-label') && !i.placeholder).length, btnNoName: q('button').filter((b) => !b.textContent.trim() && !b.getAttribute('aria-label')).length, links: q('a[href]').map((x) => x.href).filter((h) => /^https?:/.test(h)) }; }).catch(() => ({ links: [] }));
    if (dom.noAlt) issues.push(['low', `${dom.noAlt} images without alt`]); if (!dom.lang) issues.push(['low', 'html lang missing']); if (!dom.viewport) issues.push(['med', 'viewport meta missing (bad on phones)']); if (!dom.desc) issues.push(['low', 'meta description missing']); if (!dom.title) issues.push(['low', 'empty page title']); if (dom.noLabel) issues.push(['low', `${dom.noLabel} inputs without label/placeholder`]); if (dom.btnNoName) issues.push(['low', `${dom.btnNoName} buttons without name`]);
    let m = null; { const q = await openChromePage(); try { m = await collect(q, a.url, { mobile: true }); const ov = await q.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 4).catch(() => false); if (ov) issues.push(['med', 'horizontal overflow on a 390 px phone screen']); } catch { m = null; } finally { try { await q.close(); } catch {} } }
    return { dom, links: dom.links, req: L.req.length, ms: L.ms, mobile: m };
  });
  // broken links (same-site, passive HEAD/GET, max 25)
  const seen = new Set(); let checked = 0, broken = 0;
  for (const l of (res.links || [])) { let x; try { x = new URL(l); } catch { continue; } x.hash = ''; const k = x.href; if (seen.has(k) || !ownHost(x.hostname) || checked >= 25) continue; seen.add(k); checked++;
    try { let r = await fetch(k, { method: 'HEAD', redirect: 'follow', signal: AbortSignal.timeout(10000) }); if (r.status === 405 || r.status === 403) r = await fetch(k, { redirect: 'follow', signal: AbortSignal.timeout(10000) }); if (r.status >= 400) { broken++; issues.push(['med', `broken link ${r.status}: ${redact(k)}`]); } } catch (e) { broken++; issues.push(['med', `link unreachable: ${redact(k)}`]); } }
  if (res.mobile) { const mo = res.mobile; for (const e of (mo.errs || []).slice(0, 3)) issues.push(['med', 'mobile page error: ' + e]); }
  const cnt = { high: 0, med: 0, low: 0 }; for (const [s] of issues) cnt[s]++;
  return `bug hunt ${redact(a.url)} (own site, passive checks only)\nload ${res.ms} ms, ${res.req} requests, ${checked} same-site links checked (${broken} broken)\nissues: ${issues.length} (high ${cnt.high}, medium ${cnt.med}, low ${cnt.low})\n` + issues.sort((x, y) => 'hmlow'.indexOf(x[0][0]) - 'hmlow'.indexOf(y[0][0])).slice(0, 30).map(([s, t]) => `[${s}] ${t}`).join('\n');
}
async function sessionSave(a) {
  const name = sname(a.name); const dom = String(a.domain || '').toLowerCase().replace(/^\./, '');
  return runChrome(async () => { const p = await openChromePage(); try { const all = await cdpCookies(p); const mine = all.filter((c) => !dom || c.domain.replace(/^\./, '').endsWith(dom)); fs.mkdirSync(DATA, { recursive: true }); const f = path.join(DATA, name + '.json.enc'); let prev = { cookies: [] }; try { prev = dec(fs.readFileSync(f)); } catch {} const keep = prev.cookies.filter((c) => !mine.some((m) => m.name === c.name && m.domain === c.domain && m.path === c.path)); fs.writeFileSync(f, enc({ saved: new Date().toISOString(), cookies: [...keep, ...mine] })); return `session "${name}" saved: ${mine.length} cookies from the browser${dom ? ' for ' + dom : ''} (values are stored encrypted on the hub, never printed). Cookie names: ${mine.slice(0, 15).map((c) => c.name).join(', ') || 'none'}`; } finally { try { await p.close(); } catch {} } });
}
function sessionList() { try { fs.mkdirSync(DATA, { recursive: true }); } catch {} const out = []; for (const f of fs.readdirSync(DATA).filter((x) => x.endsWith('.json.enc'))) { try { const s = dec(fs.readFileSync(path.join(DATA, f))); const doms = [...new Set(s.cookies.map((c) => c.domain.replace(/^\./, '')))]; out.push(`${f.replace('.json.enc', '')}: ${s.cookies.length} cookies, domains ${doms.slice(0, 6).join(', ')}, saved ${s.saved}`); } catch { out.push(f + ': unreadable'); } } return out.length ? out.join('\n') : 'no saved sessions'; }
async function sessionLoad(a) {
  let s; try { s = dec(fs.readFileSync(path.join(DATA, sname(a.name) + '.json.enc'))); } catch { return 'error: no such saved session'; }
  return runChrome(async () => { const p = await openChromePage(); try { const c = await p.createCDPSession(); await c.send('Network.enable'); const r = await c.send('Network.setCookies', { cookies: s.cookies.map((k) => ({ name: k.name, value: k.value, domain: k.domain, path: k.path || '/', secure: !!k.secure, httpOnly: !!k.httpOnly, expires: k.expires > 0 ? k.expires : undefined })) }); return `session "${sname(a.name)}" loaded into the shared browser: ${s.cookies.length} cookies (success=${r.success !== false}).`; } finally { try { await p.close(); } catch {} } });
}
const ALOG = () => path.join(DATA, 'accounts-log.json');
function acctRead() { try { return JSON.parse(fs.readFileSync(ALOG(), 'utf8')); } catch { return []; } }
function accountLog(a) {
  const site = String(a.site || '').toLowerCase().trim().slice(0, 60), address = String(a.address || '').trim().slice(0, 100), status = String(a.status || 'created').slice(0, 30), note = String(a.note || '').slice(0, 200);
  if (!site || !address) return 'error: site and address are required';
  if (/pass(word)?\s*[:=]|token\s*[:=]|secret\s*[:=]|sk-[a-z0-9]{10}/i.test(note + address)) return 'error: never write passwords or keys in the account list (they go to the vault)';
  const L = acctRead(); const ex = L.find((x) => x.site === site && x.address === address);
  if (ex) { ex.status = status; if (note) ex.note = note; ex.updated = new Date().toISOString(); } else { const same = L.filter((x) => x.site === site).length; L.push({ site, address, status, note, created: new Date().toISOString(), updated: new Date().toISOString() }); fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(ALOG(), JSON.stringify(L, null, 1)); return `logged ${site} ${address} (${status}). Total accounts ${L.length}.${same ? ' WARNING: another account for this site is already listed, one account per provider.' : ''}`; }
  fs.mkdirSync(DATA, { recursive: true }); fs.writeFileSync(ALOG(), JSON.stringify(L, null, 1)); return `updated ${site} ${address} -> ${status}. Total accounts ${L.length}.`;
}
function accountList() { const L = acctRead(); return L.length ? `accounts ${L.length}:\n` + L.map((x, i) => `${i + 1}. ${x.site} | ${x.address} | ${x.status} | ${x.created.slice(0, 16)}${x.note ? ' | ' + x.note : ''}`).join('\n') : 'no accounts logged'; }
const NOTE = []; 
async function notifyOwner(a) {
  const text = String(a.text || '').trim(); if (!text) return 'error: text is required';
  if (/\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|\d{6,}:[A-Za-z0-9_-]{30,})/.test(text) || /pass(word)?\s*[:=]/i.test(text)) return 'error: never send secrets in a notification';
  const now = Date.now(); while (NOTE.length && now - NOTE[0] > 3600000) NOTE.shift(); if (NOTE.length >= 20) return 'error: notification limit reached (20 per hour)';
  const tok = String(globalThis.__HUBKEYS?.tg || '').trim(); if (!tok) return 'error: telegram token not available';
  // The owner's chat id comes from the environment. A hardcoded id would send another install's
  // notifications to whoever that id belongs to, so there is no fallback: no OWNER_ID, no message.
  const owner = Number(process.env.OWNER_ID || 0);
  if (!owner) return 'error: OWNER_ID is not set, so there is no owner chat to notify';
  if (a.file) {
    const root = path.resolve(process.env.HUB_WORK || '/home/sandbox/hub/work'); const fp = path.resolve(root, String(a.file));
    if (!fp.startsWith(root + path.sep)) return 'error: file must be inside the work folder';
    if (/(^|[\/._-])(key|keys|token|secret|\.env|session|cookie|enc|vault|pass)/i.test(path.relative(root, fp))) return 'error: that file name looks like a secret, not sent';
    let buf; try { buf = fs.readFileSync(fp); } catch { return 'error: file not found'; } if (buf.length > 45e6) return 'error: file over 45 MB';
    const ext = path.extname(fp).toLowerCase(); const kind = /^\.(png|jpe?g|webp)$/.test(ext) ? ['sendPhoto', 'photo'] : /^\.(mp4|mov|webm)$/.test(ext) ? ['sendVideo', 'video'] : /^\.(mp3|ogg|wav|m4a)$/.test(ext) ? ['sendAudio', 'audio'] : ['sendDocument', 'document'];
    const fd = new FormData(); fd.append('chat_id', String(owner)); fd.append('caption', ('Arow: ' + text).slice(0, 900)); fd.append(kind[1], new Blob([buf]), path.basename(fp));
    const rr = await fetch(`https://api.telegram.org/bot${tok}/${kind[0]}`, { method: 'POST', body: fd, signal: AbortSignal.timeout(60000) }); const jj = await rr.json().catch(() => ({}));
    if (!jj.ok) return 'error: telegram refused file: ' + String(jj.description || rr.status).slice(0, 80);
    NOTE.push(now); return `sent ${path.basename(fp)} (${kind[1]}, ${Math.round(buf.length / 1024)} KB) to owner on Telegram (message_id ${jj.result.message_id}, ${NOTE.length} this hour)`;
  }
  const r = await fetch(`https://api.telegram.org/bot${tok}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ chat_id: owner, text: ('Arow: ' + text).slice(0, 3500), disable_web_page_preview: true }), signal: AbortSignal.timeout(15000) });
  const j = await r.json().catch(() => ({})); if (!j.ok) return 'error: telegram refused: ' + String(j.description || r.status).slice(0, 80);
  NOTE.push(now); return `sent to owner on Telegram (message_id ${j.result.message_id}, ${NOTE.length} this hour)`;
}

const MT = 'https://api.mail.tm';
async function mtj(path, opt = {}) { const r = await fetch(MT + path, { ...opt, headers: { 'content-type': 'application/json', ...(opt.headers || {}) }, signal: AbortSignal.timeout(20000) }); const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t.slice(0, 200); } return { s: r.status, j }; }
async function mtTok() { const { pwSub, PWDIR } = await import('./browser.js'); const fs = await import('node:fs'); const addr = (() => { try { return fs.readFileSync(PWDIR() + '/mailtm.addr', 'utf8').trim(); } catch { return ''; } })(); if (!addr) throw new Error('no mailbox yet, call mailtm_create first'); const r = await mtj('/token', { method: 'POST', body: JSON.stringify({ address: addr, password: (() => { try { return JSON.parse(fs.readFileSync(PWDIR() + '/mailtm.json', 'utf8')).pw; } catch { return pwSub('{{pw:mailtm}}'); } })() }) }); if (r.s !== 200) { let L = -1; try { L = fs.statSync(PWDIR() + '/mailtm').size; } catch {} throw new Error('token ' + r.s + ' addr=' + addr + ' pwfile_len=' + L + ' cwd=' + process.cwd().slice(-25) + ' resp=' + JSON.stringify(r.j).slice(0, 80)); } return r.j.token; }
async function mailtm(name, a) {
  const fs = await import('node:fs');
  if (name === 'mailtm_create') {
    const lp = String(a.local || 'arow.ai').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 30);
    const d = await mtj('/domains'); const dom = d.j?.['hydra:member']?.[0]?.domain; if (!dom) return 'error: no domain from mail.tm (' + d.s + ')';
    const { pwSub, PWDIR } = await import('./browser.js'); const pw = pwSub('{{pw:mailtm}}');
    const lp2 = lp.replace(/\./g, '_'); for (const loc of [lp2, lp.replace(/\./g, ''), lp2 + '1', lp2 + '2']) { const addr = loc + '@' + dom; const r = await mtj('/accounts', { method: 'POST', body: JSON.stringify({ address: addr, password: pw }) }); if (r.s === 201) { fs.mkdirSync(PWDIR(), { recursive: true }); fs.writeFileSync(PWDIR() + '/mailtm.addr', addr); fs.writeFileSync(PWDIR() + '/mailtm.json', JSON.stringify({ addr, pw }), { mode: 0o600 }); return 'created mailbox ' + addr + ' (password held in hub, never shown). Use mailtm_inbox to read mail.'; } if (r.s !== 422) return 'error ' + r.s + ' ' + JSON.stringify(r.j).slice(0, 150); }
    return 'error: all name variants taken';
  }
  const tok = await mtTok(); const H = { authorization: 'Bearer ' + tok };
  if (name === 'mailtm_inbox') { const r = await mtj('/messages', { headers: H }); const L = (r.j?.['hydra:member'] || []).slice(0, 15); return L.length ? L.map((m) => `${m.id} | ${m.createdAt} | from ${m.from?.address} | ${String(m.subject).slice(0, 80)} | ${String(m.intro).slice(0, 80)}`).join('\n') : 'inbox empty (0 messages)'; }
  if (name === 'mailtm_read') { const r = await mtj('/messages/' + encodeURIComponent(String(a.id || '')), { headers: H }); if (r.s !== 200) return 'error ' + r.s; const txt = String(r.j.text || '').slice(0, 2500); const codes = [...new Set((txt + ' ' + r.j.subject).match(/\b\d{6,8}\b|\b[A-Z0-9]{6,8}\b/g) || [])].slice(0, 6); return `from ${r.j.from?.address}\nsubject ${r.j.subject}\ncode-like strings: ${codes.join(', ') || 'none'}\n${txt}`; }
}

const EXTD = () => process.env.HUB_EXT || '/home/container/ext';
const CHROME = () => process.env.HUB_CHROME || '/home/container/chrome/chrome-linux64/chrome';
async function extTool(name, a) {
  const fs = await import('node:fs'); const path = await import('node:path'); const cp = await import('node:child_process'); const os = await import('node:os');
  fs.mkdirSync(EXTD(), { recursive: true });
  const man = (dir) => { try { return JSON.parse(fs.readFileSync(path.join(EXTD(), dir, 'manifest.json'), 'utf8')); } catch { return null; } };
  const dirs = () => fs.readdirSync(EXTD()).filter((x) => man(x));
  if (name === 'ext_list') { const L = dirs().map((x) => { const m = man(x); return `${x} | ${String(m.name).slice(0, 50)} | v${m.version} | manifest v${m.manifest_version}`; }); return L.length ? L.join('\n') : 'no extensions installed (0)'; }
  if (name === 'ext_remove') { const n = String(a.name || '').replace(/[^a-zA-Z0-9._-]/g, ''); if (!n || !fs.existsSync(path.join(EXTD(), n))) return 'error: not installed'; fs.rmSync(path.join(EXTD(), n), { recursive: true, force: true }); return 'removed ' + n; }
  if (name === 'ext_install') {
    const src = String(a.source || '').trim(); let buf; let slug = String(a.name || '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 40);
    if (/^[a-p]{32}$/.test(src)) { slug = slug || src; const u = `https://clients2.google.com/service/update2/crx?response=redirect&os=linux&arch=x64&os_arch=x86_64&nacl_arch=x86-64&prod=chromium&prodchannel=unknown&prodversion=159.0.0.0&lang=en-US&acceptformat=crx3&x=id%3D${src}%26installsource%3Dondemand%26uc`; const r = await fetch(u, { signal: AbortSignal.timeout(60000) }); if (!r.ok) return 'error: store download ' + r.status; buf = Buffer.from(await r.arrayBuffer()); }
    else if (/^https?:\/\//.test(src)) { slug = slug || (new URL(src).pathname.split('/').pop() || 'ext').replace(/\.(crx|zip)$/i, '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 40) || 'ext'; const r = await fetch(src, { signal: AbortSignal.timeout(60000) }); if (!r.ok) return 'error: download ' + r.status; buf = Buffer.from(await r.arrayBuffer()); }
    else return 'error: source must be a 32-letter Chrome Web Store id or an https URL of a .crx/.zip';
    if (buf.length > 60e6) return 'error: too big';
    if (buf.slice(0, 4).toString() === 'Cr24') { const ver = buf.readUInt32LE(4); const off = ver === 2 ? 16 + buf.readUInt32LE(8) + buf.readUInt32LE(12) : 12 + buf.readUInt32LE(8); buf = buf.slice(off); }
    if (buf.slice(0, 2).toString() !== 'PK') return 'error: not a zip/crx file';
    const tmp = path.join(os.tmpdir(), 'ext-' + Date.now() + '.zip'); fs.writeFileSync(tmp, buf); const dest = path.join(EXTD(), slug); fs.rmSync(dest, { recursive: true, force: true });
    await new Promise((res, rej) => cp.execFile('python3', ['-c', 'import zipfile,sys;zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])', tmp, dest], (e) => e ? rej(e) : res())); fs.rmSync(tmp, { force: true });
    const m = man(slug); if (!m) { fs.rmSync(dest, { recursive: true, force: true }); return 'error: no manifest.json in the package'; }
    return `installed ${slug}: ${m.name} v${m.version} (manifest v${m.manifest_version}). Use ext_open to run it.`;
  }
  if (name === 'ext_open') {
    let u = String(a.url || ''); if (!/^https?:\/\//i.test(u)) u = 'https://' + u; const ex = dirs(); if (!ex.length) return 'error: no extensions installed, use ext_install first';
    // The installed extensions are loaded into the shared real Chrome at launch (browser.js), so this is the same
    // browser every other tool uses: one profile, one cookie jar, extensions present.
    const br = await openChromeBrowser();
    await new Promise((r) => setTimeout(r, 1800));
    const ids = [...new Set(br.targets().map((t) => t.url()).filter((x) => x.startsWith('chrome-extension://')).map((x) => x.split('/')[2]))];
    const loaded = [];
    for (const id of ids) { const p0 = await br.newPage(); try { await p0.goto('chrome-extension://' + id + '/manifest.json', { timeout: 8000 }); const j = JSON.parse(await p0.evaluate(() => document.body.innerText)); loaded.push(`${id} ${String(j.name).slice(0, 40)} v${j.version}`); } catch { loaded.push(id + ' (manifest not readable)'); } await p0.close().catch(() => {}); }
    const p = await br.newPage();
    try {
      await p.setViewport({ width: 480, height: 900, deviceScaleFactor: 2 });
      const v = await br.version();
      await p.setUserAgent(`Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) ${String(v).replace('HeadlessChrome', 'Chrome')} Safari/537.36`).catch(() => {});
      await p.evaluateOnNewDocument(() => { try { Object.defineProperty(navigator, 'webdriver', { get: () => false }); } catch {} }).catch(() => {});
      const r = await p.goto(u, { waitUntil: 'networkidle2', timeout: 30000 }).catch(() => null);
      await new Promise((x) => setTimeout(x, Math.min(Number(a.wait_s) || 2, 15) * 1000));
      const info = await p.evaluate(() => ({ title: document.title, text: (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').slice(0, 1500) }));
      return `browser mode: ${browserMode()}\nextensions loaded in browser: ${loaded.length}\n${loaded.join('\n')}\nstatus ${r?.status?.()}\ntitle ${info.title}\ntext:\n${info.text}`;
    } finally { await p.close().catch(() => {}); }
  }
}

async function videoUnderstand(a) {
  const fs = await import('node:fs'); const path = await import('node:path'); const cp = await import('node:child_process'); const os = await import('node:os');
  const { transcribeBuf, describeBuf } = await import('./tools3.js');
  const url = String(a.url || '').trim(); if (!/^https?:\/\//i.test(url)) return 'error: need a public http(s) video link';
  const PYD = process.env.HUB_PY || '/home/container/py'; const YT = PYD + '/yt-dlp';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vu-')); const out = []; const done = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} };
  const run = (file, args, ms) => new Promise((res) => cp.execFile(file, args, { timeout: ms, maxBuffer: 8e6, cwd: dir, env: { ...process.env, PYTHONPATH: PYD + '/lib' } }, (e, so, se) => res({ ok: !e, so: String(so || ''), se: String(se || '') })));
  const blocked = (s) => /sign in to confirm|not a bot|login required|log in|rate-limit|HTTP Error 4(03|29)|age|private|unavailable/i.test(s) ? s.trim().split('\n').slice(-1)[0].slice(0, 200) : '';
  try {
    const info = await run(YT, ['--no-playlist', '--no-warnings', '--skip-download', '--print', '%(title)s ||| %(uploader)s ||| %(duration)s ||| %(description).400s', url], 60000);
    if (!info.ok) { const b = blocked(info.se); return (b ? 'BLOCKED by the site (not bypassed): ' + b : 'error reading the link: ' + info.se.trim().split('\n').slice(-1)[0].slice(0, 200)); }
    const [title, up, dur, desc] = info.so.trim().split(' ||| '); out.push(`TITLE: ${title}\nCHANNEL: ${up}\nDURATION: ${dur}s\nDESCRIPTION: ${(desc || '').replace(/\s+/g, ' ').slice(0, 300)}`);
    // 1) captions
    await run(YT, ['--no-playlist', '--no-warnings', '--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', 'en.*,hi.*,en,hi', '--convert-subs', 'srt', '-o', 'cap.%(ext)s', url], 60000);
    const cf = fs.readdirSync(dir).filter((x) => x.endsWith('.srt'));
    let capText = ''; if (cf.length) capText = fs.readFileSync(path.join(dir, cf[0]), 'utf8').replace(/^\d+$/gm, '').replace(/^[\d:,]+ --> .*$/gm, '').replace(/<[^>]+>/g, '').split('\n').map((x) => x.trim()).filter(Boolean).filter((x, i, A) => x !== A[i - 1]).join(' ');
    if (capText.length > 40) out.push(`CAPTIONS (${cf[0]}): ${capText.slice(0, 2500)}`); else out.push('CAPTIONS: none available');
    // 2) speech to text when captions are missing
    if (capText.length <= 40) {
      const au = await run(YT, ['--no-playlist', '--no-warnings', '-f', 'bestaudio[filesize<20M]/bestaudio[filesize_approx<20M]/worstaudio', '-o', 'aud.%(ext)s', url], 90000);
      const af = fs.readdirSync(dir).find((x) => x.startsWith('aud.'));
      if (!au.ok || !af) { const b = blocked(au.se); out.push('SPEECH: ' + (b ? 'BLOCKED (not bypassed): ' + b : 'audio download failed: ' + au.se.trim().split('\n').slice(-1)[0].slice(0, 150))); }
      else { const t = await transcribeBuf(fs.readFileSync(path.join(dir, af)), af); out.push('SPEECH-TO-TEXT (groq whisper): ' + String(t).slice(0, 2500)); }
    }
    // 3) frames
    if (a.frames !== false) {
      const vd = await run(YT, ['--no-playlist', '--no-warnings', '-f', 'worst[ext=webm]/worst[ext=mp4]/worst', '-o', 'vid.%(ext)s', url], 90000);
      const vf = fs.readdirSync(dir).find((x) => x.startsWith('vid.') && !x.endsWith('.part'));
      if (!vd.ok || !vf) out.push('FRAMES: video download failed: ' + vd.se.trim().split('\n').slice(-1)[0].slice(0, 150));
      else {
        const ff = ['ffmpeg', ...fs.readdirSync('/home/container/.cache/ms-playwright').filter((x) => x.startsWith('ffmpeg')).map((x) => '/home/container/.cache/ms-playwright/' + x + '/ffmpeg-linux')];
        const D = Math.max(Number(dur) || 20, 4); const times = [0.1, 0.35, 0.6, 0.85].map((f) => (D * f).toFixed(1)); let n = 0; const texts = []; let used = '';
        for (const bin of ff) { for (let i = 0; i < times.length; i++) { const fn = `f${i}.jpg`; const r = await run(bin, ['-y', '-ss', times[i], '-i', vf, '-frames:v', '1', '-vf', 'scale=480:-2', fn], 40000); if (r.ok && fs.existsSync(path.join(dir, fn))) { n++; used = bin; } } if (n) break; }
        if (!n) out.push('FRAMES: could not cut frames (no working ffmpeg on the hub)');
        else { for (let i = 0; i < times.length; i++) { const fn = path.join(dir, `f${i}.jpg`); if (!fs.existsSync(fn)) continue; try { texts.push(`t=${times[i]}s: ` + (await describeBuf(fs.readFileSync(fn), 'image/jpeg', 'Describe this video frame in one short line and read any on-screen text exactly.')).slice(0, 300)); } catch (e) { texts.push(`t=${times[i]}s: vision failed ${String(e.message).slice(0, 80)}`); } } out.push(`FRAMES (${n} cut, ${texts.length} read):\n` + texts.join('\n')); }
      }
    }
    return out.join('\n\n');
  } finally { done(); }
}

export async function tool5(name, a) {
  if (name === 'video_understand') { try { return await videoUnderstand(a); } catch (e) { return 'error: ' + String(e.message).slice(0, 300); } }
  if (name.startsWith('ext_')) { try { return await extTool(name, a); } catch (e) { return 'error: ' + String(e.message).slice(0, 300); } }
  if (name.startsWith('mailtm_')) { try { return await mailtm(name, a); } catch (e) { return 'error: ' + e.message; } }
  try {
    if (name === 'site_inspect') return await siteInspect(a);
    if (name === 'bug_hunt') return await bugHunt(a);

// ---- MCP: outside servers, one call at a time ----
async function mcpTools(a) {
  const m = await import('./mcp.js');
  const name = String(a.server || '');
  try {
    return await m.withServer(name, async (sess, init) => {
      const tools = await sess.tools();
      if (!tools.length) return 'server "' + name + '" has no tools';
      const head = 'server "' + name + '" (' + (init?.serverInfo?.name || 'unnamed') + ' ' + (init?.serverInfo?.version || '') + ') has ' + tools.length + ' tool(s):';
      return head + '\n' + tools.map((t) => '- ' + t.name + ': ' + String(t.description || '').slice(0, 160) + (t.inputSchema?.properties ? ' [fields: ' + Object.keys(t.inputSchema.properties).join(', ') + ']' : '')).join('\n');
    });
  } catch (e) { return 'error: ' + String(e.message).slice(0, 300); }
}

// ---- setup summary and worktree audit ----
function hubDump() {
  const root = HUBROOT();
  const out = [];
  out.push('hub: ' + root + '  node ' + process.version + '  pid ' + process.pid);
  out.push('work dir: ' + (process.env.HUB_WORK || path.join(root, 'work')));
  // start.mjs reads keys/ into memory and then deletes the directory, so the live list is the in-memory
  // one. Names only: a value must never reach a reply.
  const keys = path.join(root, 'keys');
  let keyNames = Object.keys(globalThis.__HUBKEYS || {}).sort();
  let keySource = 'loaded in memory (keys/ is wiped after boot)';
  if (!keyNames.length) {
    try { keyNames = fs.readdirSync(keys).map((n) => n.replace(/\.(txt|key|json)$/i, '')).filter((n) => !/^readme/i.test(n)).sort(); keySource = keys; } catch { keySource = 'nowhere: ' + keys + ' does not exist'; }
  }
  out.push('provider keys present (names only): ' + (keyNames.join(', ') || 'none') + ' [' + keySource + ']');
  const mem = path.join(root, 'data', 'hubmem');
  let files = [];
  try { files = fs.readdirSync(mem).map((n) => { const st = fs.statSync(path.join(mem, n)); return n + ' ' + (st.size > 10240 ? Math.round(st.size / 1024) + ' KB' : st.size + ' B'); }); } catch {}
  out.push('state files: ' + (files.join(', ') || 'none'));
  let jobs = 0, running = 0, schedules = 0;
  try { const j = JSON.parse(fs.readFileSync(path.join(mem, 'jobs.json'), 'utf8')); const a = Array.isArray(j) ? j : Object.values(j); jobs = a.length; running = a.filter((x) => x && x.status === 'running').length; } catch {}
  try { const j = JSON.parse(fs.readFileSync(path.join(mem, 'schedules.json'), 'utf8')); schedules = (Array.isArray(j) ? j : Object.values(j)).length; } catch {}
  out.push('jobs: ' + jobs + ' (' + running + ' running)  schedules: ' + schedules);
  let backups = [];
  try { backups = fs.readdirSync(path.join(root, 'work', 'backups')).filter((n) => n.endsWith('.tar.gz')); } catch {}
  out.push('backups: ' + (backups.length ? backups.sort().slice(-1)[0] : 'none yet'));
  let skills = 0;
  try { skills = fs.readdirSync(path.join(root, 'app', 'skills')).length; } catch {}
  out.push('skills on disk: ' + skills);
  return out.join('\n');
}
function gitIn(repo, args) {
  return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', timeout: 30000, stdio: 'pipe' });
}
function duOf(p) {
  return execFileSync('du', ['-sk', p], { encoding: 'utf8', timeout: 30000, stdio: 'pipe' });
}
function worktreeList(a) {
  const repo = path.resolve(String(a.repo || process.env.HUB_WORK || path.join(HUBROOT(), 'work')));
  if (!fs.existsSync(path.join(repo, '.git'))) return 'error: ' + repo + ' is not a git repository';
  let raw;
  try { raw = gitIn(repo, ['worktree', 'list', '--porcelain']); } catch (e) { return 'error: git worktree list failed: ' + String(e.message).slice(0, 120); }
  const trees = raw.split('\n\n').filter(Boolean).map((blk) => {
    const g = (k) => (new RegExp('^' + k + ' (.+)$', 'm').exec(blk) || [])[1] || '';
    return { path: g('worktree'), head: g('HEAD').slice(0, 8), branch: g('branch').replace('refs/heads/', '') || '(detached)' };
  });
  if (trees.length <= 1) return 'only the main tree in ' + repo + ' (' + (trees[0]?.branch || '?') + '), nothing to prune';
  return trees.map((t) => {
    let size = '?', age = '?', merged = 'unknown', dirty = 'unknown';
    try { const st = fs.statSync(t.path); age = Math.round((Date.now() - st.mtimeMs) / 86400000) + 'd'; } catch {}
    try { size = Math.round(Number(duOf(t.path).split(/\s+/)[0]) / 1024) + ' MB'; } catch {}
    try { gitIn(repo, ['merge-base', '--is-ancestor', t.head, 'HEAD']); merged = 'yes'; } catch { merged = 'no'; }
    try { dirty = gitIn(t.path, ['status', '--porcelain']).trim() ? 'yes' : 'no'; } catch {}
    return t.path + '  ' + t.branch + '  ' + age + '  ' + size + '  merged: ' + merged + '  uncommitted: ' + dirty;
  }).join('\n');
}
function worktreePrune(a) {
  if (a.confirm !== true) return 'refused: pass confirm=true. Pruning removes worktrees, and uncommitted work in them goes with them.';
  const repo = path.resolve(String(a.repo || process.env.HUB_WORK || path.join(HUBROOT(), 'work')));
  if (!fs.existsSync(path.join(repo, '.git'))) return 'error: ' + repo + ' is not a git repository';
  const listing = worktreeList(a);
  // Never touch the main worktree: it is the repo itself, and it always looks merged and clean.
  const lines = listing.split('\n').filter((l) => l.includes('merged: yes') && l.includes('uncommitted: no') && !l.startsWith(repo + '  '));
  if (!lines.length) return 'nothing to prune: no worktree is both merged and clean\n' + listing;
  const removed = [];
  for (const l of lines) {
    const p = l.split(/\s{2,}/)[0];
    try { gitIn(repo, ['worktree', 'remove', p]); removed.push(p); } catch (e) { removed.push(p + ' (failed: ' + String(e.message).slice(0, 60) + ')'); }
  }
  return 'pruned ' + removed.length + ': ' + removed.join(', ');
}
    if (name === 'hub_backup') return await hubBackup();
    if (name === 'hub_dump') return hubDump();
    if (name === 'worktree_list') return worktreeList(a);
    if (name === 'worktree_prune') return worktreePrune(a);
    if (name === 'mcp_add') { try { const m = await import('./mcp.js'); const r = m.addServer({ name: a.name, cmd: a.cmd, args: a.args || [], note: a.note }); return 'registered MCP server "' + r.name + '" (' + r.cmd + ' ' + r.args.join(' ') + '). Use mcp_tools to see what it offers.'; } catch (e) { return 'error: ' + e.message.slice(0, 200); } }
    if (name === 'mcp_list') { const m = await import('./mcp.js'); const l = m.listServers(); return l.length ? l.map((x) => x.name + '  ' + x.cmd + ' ' + x.args.join(' ') + (x.note ? '  (' + x.note + ')' : '')).join('\n') : 'no MCP servers registered'; }
    if (name === 'mcp_tools') return await mcpTools(a);
    if (name === 'mcp_call') { try { const m = await import('./mcp.js'); return await m.withServer(String(a.server || ''), async (sess) => { await sess.initialize(); const r = await sess.call(a.tool, a.args || {}); return m.flattenResult(r); }); } catch (e) { return 'error: ' + String(e.message).slice(0, 300); } }
    if (name === 'mcp_remove') { const m = await import('./mcp.js'); return m.removeServer(a.server) ? 'removed MCP server "' + a.server + '"' : 'no MCP server called "' + a.server + '"'; }
    if (name === 'hook_add') { const H = await import('./hooks.js'); const r = H.addHook(a); return r.error ? 'error: ' + r.error : 'hook ' + r.id + ' added on ' + r.event + ': ' + a.cmd; }
    if (name === 'hook_list') { const H = await import('./hooks.js'); const L = H.listHooks(); return L.length ? L.map(H.hookLine).join('\n') : 'no hooks yet (hook_add to make one)'; }
    if (name === 'hook_remove') { const H = await import('./hooks.js'); return H.removeHook(a.id) ? 'hook ' + a.id + ' removed' : 'no hook with that id'; }
    if (name === 'hook_test') { const H = await import('./hooks.js'); const out = await H.runHooks(String(a.event || ''), { test: true, at: new Date().toISOString() }); return out.length ? out.map((x) => x.id + ' exit ' + x.code + ': ' + (x.out || '(no output)')).join('\n') : 'no hooks on ' + (a.event || '?'); }
    if (name === 'pair_list') { const P = await import('./pairing.js'); const d = P.listPairs(); return 'waiting (' + d.pending.length + '): ' + (d.pending.map(P.pairLine).join('; ') || 'none') + '\napproved (' + d.approved.length + '): ' + (d.approved.map((x) => x.id + (x.name ? ' ' + x.name : '')).join(', ') || 'none'); }
    if (name === 'pair_approve') { const P = await import('./pairing.js'); const r = P.approvePair(a.code); return r.error ? 'error: ' + r.error : 'approved ' + r.id + (r.name ? ' (' + r.name + ')' : '') + ' — he can talk to you now'; }
    if (name === 'pair_deny') { const P = await import('./pairing.js'); const r = P.denyPair(a.code); return r.error ? 'error: ' + r.error : 'refused ' + r.id; }
    if (name === 'webhook_add') { const W = await import('./webhook.js'); const r = W.addWebhook({ name: a.name }); return 'webhook "' + r.name + '" made: id ' + r.id + (W.publicBase() ? '\nURL: ' + W.publicBase() + '/hook/' + r.id : '\nURL path: /hook/' + r.id + ' (no base URL set on this hub)') + '\nPOST JSON to it and the payload arrives as your message.'; }
    if (name === 'webhook_list') { const W = await import('./webhook.js'); const L = W.listWebhooks(); return L.length ? L.map(W.hookLine).join('\n') : 'no webhooks yet (webhook_add to make one)'; }
    if (name === 'webhook_remove') { const W = await import('./webhook.js'); return W.removeWebhook(a.id) ? 'webhook ' + a.id + ' removed' : 'no webhook with that id'; }
    if (name === 'webhook_events') { const W = await import('./webhook.js'); const n = Math.min(Math.max(Number(a.n) || 5, 1), 20); const L = W.recentEvents(a.id, n); return L.length ? L.map((x) => x.ts + ' [' + x.id + '] ' + String(x.payload).slice(0, 400)).join('\n') : 'nothing received yet'; }
    if (name === 'hub_backups') return hubBackups(a);
    if (name === 'hub_restore') return await hubRestore(a);
    if (name === 'hub_logs') return hubLogs(a);
    if (name === 'hub_config') return hubConfig(a);
    if (name === 'osv_audit') return osvAudit(a);
    if (name === 'persona') return persona(a);
    if (name === 'hub_logout') return hubLogout(a);
    if (name === 'session_save') return await sessionSave(a);
    if (name === 'session_list') return sessionList();
    if (name === 'session_load') return await sessionLoad(a);

// ---- persona: the one part of the system prompt the owner writes ----
// Everything else in the prompt is code. This is a file he can edit, and it is read into every system prompt,
// so a change to how Arow talks does not need a deploy.
const personaPath = () => {
  // The hub process runs from work/, and its HUB_DATA can arrive relative, which put SOUL.md in work/data.
  // An absolute HUB_DATA wins; otherwise the container's real data dir, which is where every other state file is.
  const d = String(process.env.HUB_DATA || '');
  return path.join(d.startsWith('/') ? d : '/home/container/data', 'SOUL.md');
};
const personaText = () => { try { return fs.readFileSync(personaPath(), 'utf8').slice(0, 4000); } catch { return ''; } };
function persona(a = {}) {
  const p = personaPath();
  const action = String(a.action || 'get').toLowerCase();
  if (action === 'get') { const t = personaText(); return t ? t : 'no persona yet (' + p + '). Write one with action=set text=...'; }
  if (action === 'set') {
    const t = String(a.text || '').slice(0, 4000);
    if (t.trim().length < 10) return 'error: write the actual persona (at least 10 characters)';
    fs.writeFileSync(p, t);
    return 'persona written (' + t.length + ' chars) to ' + p + '. It is part of the system prompt from the next turn.';
  }
  return 'unknown action: ' + action + ' (get | set)';
}

// ---- supply-chain audit ----
// OSV is Google's open vulnerability database and needs no key. The hub reads its own package.json, asks OSV
// about every pinned version in one batch, and names only the packages that have a known advisory.
async function osvAudit(a = {}) {
  const root = process.env.HUB_ROOT || '/home/container';
  const pkgPath = String(a.path || path.join(root, 'app', 'package.json'));
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')); } catch (e) { return 'error: cannot read ' + pkgPath + ' (' + String(e.message).slice(0, 90) + ')'; }
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  // package.json here uses ranges, not pins, so the installed copy is what OSV can be asked about: the version
  // that is actually on disk is the one that matters for an advisory anyway.
  const installed = (name) => {
    try { return String(JSON.parse(fs.readFileSync(path.join(path.dirname(pkgPath), 'node_modules', name, 'package.json'), 'utf8')).version || ''); } catch { return ''; }
  };
  // This hub declares no dependencies at all: its packages come with the container image and sit in
  // node_modules. When the manifest is empty, the installed tree is the honest thing to audit.
  const nm = path.join(path.dirname(pkgPath), 'node_modules');
  if (!Object.keys(deps).length) {
    try {
      for (const n of fs.readdirSync(nm)) {
        if (n.startsWith('.')) continue;
        if (n.startsWith('@')) { try { for (const m of fs.readdirSync(path.join(nm, n))) deps[n + '/' + m] = '*'; } catch {} continue; }
        deps[n] = '*';
      }
    } catch {}
  }
  const list = Object.entries(deps).map(([name, ver]) => {
    const raw = String(ver).replace(/^[^0-9]*/, '');
    const version = /^\d/.test(raw) ? raw : installed(name);
    return { name, version, declared: String(ver) };
  }).filter((d) => /^\d/.test(d.version));
  if (!list.length) return 'no pinned dependencies in ' + pkgPath;
  const body = { queries: list.map((d) => ({ package: { name: d.name, ecosystem: 'npm' }, version: d.version })) };
  let r;
  try { r = await fetch('https://api.osv.dev/v1/querybatch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) }); }
  catch (e) { return 'error: OSV request failed: ' + String(e.message).slice(0, 120); }
  if (!r.ok) return 'error: OSV answered ' + r.status + ' ' + String(await r.text()).slice(0, 120);
  const j = await r.json();
  const hits = (j.results || []).map((x, i) => ({ name: list[i].name, version: list[i].version, ids: (x.vulns || []).map((v) => v.id) })).filter((x) => x.ids.length);
  return 'checked ' + list.length + ' package(s) from ' + pkgPath + ' against OSV\n' + (hits.length ? hits.map((h) => h.name + '@' + h.version + ' -> ' + h.ids.join(', ')).join('\n') : 'no known vulnerabilities');
}

// ---- the hub's own config: a small, allowlisted editor ----
// jobs.json and schedules.json are written by the runtime, and hand-editing them is how a hub loses its queue,
// so the editable set is named here and nothing else is accepted. Values stay in the file the hub already reads.
function hubConfig(a = {}) {
  // Kept inside the function on purpose: the dispatch can run before this point in the module is reached, and a
  // module-level const there threw "Cannot access before initialization" on the first real call.
  const EDITABLE = new Set(['mcp.json', 'hooks.json', 'pairs.json', 'control.json', 'public_base']);
  const dir = path.join(process.env.HUB_DATA || '/home/container/data', 'hubmem');
  const action = String(a.action || 'list').toLowerCase();
  if (action === 'list') {
    const rows = [];
    for (const f of EDITABLE) {
      try { const st = fs.statSync(path.join(dir, f)); rows.push(f + '  ' + st.size + ' B  ' + new Date(st.mtimeMs).toISOString()); }
      catch { rows.push(f + '  (not there yet)'); }
    }
    return 'editable config files:\n' + rows.join('\n') + '\nread with hub_config action=get file=<name> [key=<name>], write with action=set file=<name> key=<name> value=<text or JSON>';
  }
  const file = String(a.file || '');
  if (!EDITABLE.has(file)) return 'refused: ' + (file || '(no file given)') + ' is not in the editable set (' + [...EDITABLE].join(', ') + ')';
  const p = path.join(dir, file);
  if (action === 'get') {
    let raw = '';
    try { raw = fs.readFileSync(p, 'utf8'); } catch { return 'no such file yet: ' + file; }
    if (a.key) {
      try { const v = JSON.parse(raw)[String(a.key)]; return v === undefined ? 'no key ' + a.key + ' in ' + file : JSON.stringify(v).slice(0, 4000); }
      catch (e) { return 'refused: ' + file + ' is not valid JSON right now (' + String(e.message).slice(0, 80) + ')'; }
    }
    return raw.slice(0, 4000);
  }
  if (action === 'set') {
    if (!a.key) return 'refused: set needs key=<name> and value=<...>';
    let val = a.value === undefined ? '' : a.value;
    if (typeof val === 'string') { try { val = JSON.parse(val); } catch { /* plain text stays text */ } }
    if (file.endsWith('.json')) {
      let j = {};
      try { const raw = fs.readFileSync(p, 'utf8'); j = raw.trim() ? JSON.parse(raw) : {}; } catch (e) { if (fs.existsSync(p)) return 'refused: ' + file + ' is not valid JSON right now, not writing over it (' + String(e.message).slice(0, 60) + ')'; }
      if (!j || typeof j !== 'object' || Array.isArray(j)) return 'refused: ' + file + ' does not hold a JSON object';
      j[String(a.key)] = val;
      fs.writeFileSync(p, JSON.stringify(j, null, 1));
    } else {
      fs.writeFileSync(p, String(val));
    }
    return 'set ' + a.key + ' in ' + file + ' -> ' + JSON.stringify(val).slice(0, 160) + ' (' + fs.statSync(p).size + ' B on disk)';
  }
  return 'unknown action: ' + action + ' (list | get | set)';
}

// Logging a provider out is clearing its key from memory. Keys live in memory after boot (keys/ is wiped), so
// this is the real logout, and a restart brings them back from the keys repo.
function hubLogout(a = {}) {
  const K = globalThis.__HUBKEYS || {};
  const names = () => Object.keys(K).sort().filter((n) => !/token|webtoken|relay|farm|tg|discord/i.test(n));
  const id = String(a.provider || '').trim();
  if (!id) return 'keyed providers: ' + (names().join(', ') || 'none') + '\ngive provider=<name> to log one out';
  if (!(id in K)) return 'no key named ' + id + ' (keyed providers: ' + names().join(', ') + ')';
  delete K[id];
  return 'cleared the in-memory key for ' + id + '; still keyed: ' + (names().join(', ') || 'none') + '. Keys reload from the keys repo on the next restart.';
}

// ---- the hub's own housekeeping: backups and logs ----
function HUBROOT() { return process.env.HUB_ROOT || '/home/container'; }
function backupPaths() {
  const root = HUBROOT();
  return {
    out: path.join(root, 'work', 'backups'),
    items: [path.join(root, 'data', 'hubmem'), path.join(root, 'app', 'skills')],
  };
}
async function hubBackup() {
  const { execFileSync } = await import('node:child_process');
  const { out, items } = backupPaths();
  fs.mkdirSync(out, { recursive: true });
  const have = items.filter((p) => fs.existsSync(p));
  if (!have.length) return 'error: nothing to back up (looked in ' + items.join(', ') + ')';
  const name = 'hub-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.tar.gz';
  const file = path.join(out, name);
  // Stage a redacted copy and archive that: a backup must not carry a working webhook secret, and a
  // sender's payload can hold a token of its own, so both are cleaned before anything is written.
  const stage = path.join(HUBROOT(), 'work', '.backup-stage-' + Date.now());
  fs.rmSync(stage, { recursive: true, force: true });
  for (const p of have) fs.cpSync(p, path.join(stage, p.replace(/^\//, '')), { recursive: true });
  const redactFile = (f, fn) => { try { const t = fs.readFileSync(f, 'utf8'); const o = fn(t); if (o !== t) fs.writeFileSync(f, o); } catch {} };
  const SECRETISH = /("?secret"?\s*[:=]\s*")[^"]+(")/gi;
  const TOKENISH = /\b[A-Za-z0-9_-]{28,}\b/g;
  const stageHub = path.join(stage, (process.env.HUB_DATA || '/home/container/data').replace(/^\//, ''), 'hubmem');
  fs.rmSync(path.join(stageHub, 'webhook-secrets.json'), { force: true });
  redactFile(path.join(stageHub, 'webhooks.json'), (t) => t.replace(SECRETISH, '$1REDACTED$2'));
  for (const f of ['webhook-events.jsonl', 'hooks.log', 'resume.log']) redactFile(path.join(stageHub, f), (t) => t.replace(TOKENISH, 'REDACTED'));
  execFileSync('tar', ['czf', file, '-C', stage, ...have.map((p) => p.replace(/^\//, ''))], { timeout: 120000, stdio: 'pipe' });
  fs.rmSync(stage, { recursive: true, force: true });
  const st = fs.statSync(file);
  const count = have.map((p) => { try { return fs.readdirSync(p).length; } catch { return 0; } }).reduce((a, b) => a + b, 0);
  const kb = st.size < 10240 ? (st.size / 1024).toFixed(1) : (st.size / 1024).toFixed(0);
  return `backup made: ${name} (${kb} KB, ${count} files from ${have.length} folders: ${have.map((p) => p.replace(HUBROOT() + '/', '')).join(', ')}). Secrets left out, token-like strings in webhook-events/hooks/resume logs redacted before the archive.`;
}
function hubBackups(a = {}) {
  const { out } = backupPaths();
  let names = [];
  try { names = fs.readdirSync(out).filter((n) => /^hub-.*\.tar\.gz$/.test(n)); } catch { return 'no backups yet: ' + out + ' does not exist'; }
  // Prune is the missing half of a checkpoint list: keep the newest two whatever happens, and drop the rest
  // older than prune_days. Nothing is deleted without saying what went.
  const pruneDays = Number(a.prune_days || 0);
  if (pruneDays > 0 && names.length) {
    const cutoff = Date.now() - pruneDays * 86400000;
    const byAge = names.map((n) => ({ n, m: fs.statSync(path.join(out, n)).mtimeMs })).sort((x, y) => y.m - x.m);
    const gone = byAge.slice(2).filter((x) => x.m < cutoff);
    for (const g of gone) { try { fs.unlinkSync(path.join(out, g.n)); } catch {} }
    const left = fs.readdirSync(out).filter((n) => /^hub-.*\.tar\.gz$/.test(n));
    return 'pruned ' + gone.length + ' backup(s) older than ' + pruneDays + ' day(s): ' + (gone.map((g) => g.n).join(', ') || 'none') + '\nleft (' + left.length + '): ' + left.sort().reverse().join(', ');
  }
  if (!names.length) return 'no backups yet in ' + out;
  return names.sort().reverse().map((n) => { const st = fs.statSync(path.join(out, n)); return `${n}  ${(st.size / 1024).toFixed(0)} KB  ${st.mtime.toISOString()}`; }).join('\n');
}
async function hubRestore(a) {
  const { execFileSync } = await import('node:child_process');
  if (a.confirm !== true) return 'refused: pass confirm=true. This replaces the hub state with the backup.';
  const name = String(a.backup || '').replace(/[^A-Za-z0-9._-]/g, '');
  if (!/^hub-.*\.tar\.gz$/.test(name)) return 'refused: that is not a backup name this hub made (' + name + ')';
  const { out } = backupPaths();
  const file = path.join(out, name);
  if (!fs.existsSync(file)) return 'error: no backup called ' + name + ' in ' + out;
  const bak = path.join(HUBROOT(), 'data', 'hubmem.bak-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19));
  try { fs.cpSync(path.join(HUBROOT(), 'data', 'hubmem'), bak, { recursive: true }); } catch (e) { return 'error: could not save the current state first, so nothing was restored: ' + e.message.slice(0, 120); }
  try { execFileSync('tar', ['xzf', file, '-C', '/'], { timeout: 120000, stdio: 'pipe' }); }
  catch (e) { return 'error: unpack failed, current state is untouched and copied at ' + bak + ': ' + String(e.message).slice(0, 120); }
  return `restored ${name}; the state it replaced is kept at ${bak}. Restart the hub for the restored schedules and jobs to load.`;
}
function hubLogs(a) {
  const which = String(a.which || 'turns').toLowerCase();
  const map = { turns: 'work/turns.log', jobs: 'data/hubmem/jobs.json', resume: 'data/hubmem/resume.log', memory: 'data/hubmem/memory.json' };
  const rel = map[which];
  if (!rel) return 'error: which must be one of ' + Object.keys(map).join(', ');
  const f = path.join(HUBROOT(), rel);
  if (!fs.existsSync(f)) return 'no log yet at ' + f;
  const n = Math.min(Math.max(Number(a.lines) || 20, 1), 200);
  let lines = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean);
  const g = String(a.grep || '').trim();
  if (g) { let re; try { re = new RegExp(g, 'i'); } catch { return 'error: that filter is not a valid pattern'; } lines = lines.filter((l) => re.test(l)); }
  const tail = lines.slice(-n);
  return `${which}: ${lines.length} matching line(s), last ${tail.length} of ${rel}\n` + tail.map((l) => l.length > 600 ? l.slice(0, 600) + ' …' : l).join('\n');
}
    if (name === 'notify_owner') return await notifyOwner(a);
    if (name === 'secret_make') {
      const n = String(a.name || '').replace(/[^a-z0-9_-]/g, '').slice(0, 30); if (!n) return 'error: name a-z0-9_-';
      const { PWDIR, pwSub } = await import('./browser.js');
      const f = path.join(PWDIR(), n); const had = fs.existsSync(f);
      pwSub('{{pw:' + n + '}}'); const len = fs.readFileSync(f, 'utf8').length;
      return (had ? 'password for "' + n + '" was already in the vault, reusing it' : 'made a new password for "' + n + '"') + ' (' + len + ' chars, stored in the hub vault; you never see or print it). In the form use browser_type with text exactly {{pw:' + n + '}}. Never ask him for a password and never send him a link to set one.';
    }
    if (name === 'secret_list') { const { PWDIR } = await import('./browser.js'); try { const names = fs.readdirSync(PWDIR()).filter((f) => !/\.(addr|json|taken)$/.test(f)); return 'vault names (' + names.length + '): ' + (names.join(', ') || '(none)') + '. Values are never shown; use {{pw:NAME}}.'; } catch { return 'vault empty'; } }
    if (name === 'secret_link') { const n = String(a.name || '').replace(/[^a-z0-9_-]/g, '').slice(0, 30); if (!n) return 'error: name a-z0-9'; const tok = (await import('node:crypto')).randomBytes(16).toString('hex'); globalThis.__SEC = { name: n, tok, exp: Date.now() + 600000 }; return 'one-time link (10 min): ' + (process.env.HUB_PUBLIC || 'http://localhost:8787') + '/pwin?t=' + tok + ' . Only for a site password that must be HIS own; never for a new signup (use secret_make for those).'; }
    if (name === 'account_log') return accountLog(a);
    if (name === 'account_list') return accountList();
    if (name === 'project_rules') { const RD = path.join(process.env.HUB_DATA || '/home/container/data', 'rules'); fs.mkdirSync(RD, { recursive: true }); const pn = String(a.project || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40); if (a.action === 'list') return 'projects with rules: ' + (fs.readdirSync(RD).map((f) => f.replace(/\.md$/, '')).join(', ') || '(none)'); if (!pn) return 'error: project name a-z0-9'; const fp = path.join(RD, pn + '.md'); if (a.action === 'set') { if (!a.text) return 'error: text needed'; if (/(password|api[_ -]?key|token|secret)\s*[:=]/i.test(a.text)) return 'error: no secrets in rules'; fs.writeFileSync(fp, String(a.text).slice(0, 4000)); return 'saved rules for ' + pn + ' (' + String(a.text).length + ' chars)'; } try { return fs.readFileSync(fp, 'utf8'); } catch { return 'no rules file for ' + pn; } }
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}
const T = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
export const TOOLS5 = [
  T('site_inspect', 'Devtools-style look at a public page in Chromium: load time, requests by type, xhr/fetch API calls, failed or 4xx/5xx requests, console and page errors, cookie NAMES (never values), storage key counts, forms/links/images. Optional session = a saved session name to use the user\'s own logged-in cookies for that site. Passive only.', { url: { type: 'string' }, session: { type: 'string' } }, ['url']),
  T('bug_hunt', 'Passive bug hunt on ONE OF HIS OWN sites only (refuses other hosts): console/page errors, failed and 4xx/5xx requests, broken links, missing security headers, mixed content, mobile viewport, accessibility basics. Reports issue counts and the top issues. No attack traffic.', { url: { type: 'string' } }, ['url']),
  T('session_save', 'Save the cookies of the shared Chromium (after he logged in himself via live_view) as an encrypted named session on the hub. Optional domain filter. Never prints cookie values.', { name: { type: 'string' }, domain: { type: 'string' } }, ['name']),
  T('session_list', 'List saved sessions (names, cookie counts, domains). No values.'),
  T('session_load', 'Load a saved session back into the shared Chromium so browser tools run logged in as him.', { name: { type: 'string' } }, ['name']),
];
TOOLS5.push(
  T('secret_make', 'Make your own password for a signup or a new account: invents a strong one and stores it in the hub vault under name. The value is never returned to you and never shown to anyone; type it in the form with browser_type text {{pw:NAME}}. Use this instead of asking him for a password or sending him a link.', { name: { type: 'string' } }, ['name']),
  T('secret_list', 'List the names of passwords already in the hub vault (names only, never values).'),
  T('mailtm_create', 'Create your own free mail.tm mailbox (API, no browser, no captcha). local = address name, default arow.ai (dots become underscore, because mail.tm login breaks with dots). Password is generated and kept in the hub, you never see it.', { local: { type: 'string' } }, []),
  T('mailtm_inbox', 'List the newest messages in your mail.tm mailbox (id, time, from, subject, intro).', {}, []),
  T('mailtm_read', 'Read one message from your mail.tm mailbox by id; also shows code-like strings (verification codes).', { id: { type: 'string' } }, ['id']),
  T('ext_install', 'Install a browser extension into the hub Chromium by yourself: source = a 32-letter Chrome Web Store id, or an https URL of a .crx/.zip. Optional name = folder name.', { source: { type: 'string' }, name: { type: 'string' } }, ['source']),
  T('ext_list', 'List installed extensions (folder, name, version).', {}, []),
  T('ext_remove', 'Remove an installed extension by its folder name.', { name: { type: 'string' } }, ['name']),
  T('ext_open', 'Open a page in a Chromium that has ALL installed extensions loaded; shows which extensions are really loaded plus the page title and text. Use it to inspect sites (own sites) with an extension active. url, optional wait_s.', { url: { type: 'string' }, wait_s: { type: 'number' } }, ['url']),
  T('video_understand', 'Understand a video link he sends (YouTube, Shorts, Reels, public pages): title, channel, description, captions when they exist, else speech-to-text of the audio (free Groq whisper), plus 4 sampled frames read for on-screen text. If the site blocks the download (login, bot check) it reports the block; never bypass it, never use cookies or logins. frames=false skips frames.', { url: { type: 'string' }, frames: { type: 'boolean' } }, ['url']),
  T('notify_owner', 'Send a short progress or result message to the owner on Telegram (counts only, plain words, never secrets, never say done before it is checked, no time promises). Optional file = a real output file or screenshot in the work folder, sent with the message so he sees the actual result (never anything showing secrets). Max 20 per hour.', { text: { type: 'string' }, file: { type: 'string' } }, ['text']),
  T('account_log', 'Write one line in Arow\'s own account list: every account Arow makes on a free platform (site, address used, status such as created/unverified/blocked, short note). Never put passwords or keys here (vault only). Warns if the site already has an account (one account per provider).', { site: { type: 'string' }, address: { type: 'string' }, status: { type: 'string' }, note: { type: 'string' } }, ['site', 'address']),
  T('project_rules', 'Per-project rules file (what the project does, what it must never do, how it runs). action list | get | set with project name and text. Read it with get before changing a project; set it when he decides rules. No secrets.', { action: { type: 'string' }, project: { type: 'string' }, text: { type: 'string' } }, ['action']),
  T('account_list', 'Show Arow\'s account list (site, address, status, date). No secrets.'),
);
TOOLS5.push(
  T('hub_backup', 'Back up the hub\'s own state (data/hubmem, skills, and the schedules/jobs/memory files) into one tar.gz under work/backups. Returns the file name, its real size and what went in. Use before a risky change or when he asks for a backup.'),
  T('hub_backups', 'List the hub backups on disk: name, size, when it was made. Optional prune_days=N deletes backups older than N days, always keeping the newest two, and says what it removed.', { prune_days: { type: 'integer' } }),
  T('hub_restore', 'Restore the hub state from one backup made by hub_backup. It first copies the current data/hubmem to data/hubmem.bak-<time>, then unpacks the backup over it. Needs confirm=true; refuses anything that is not a backup file this hub made.', { backup: { type: 'string' }, confirm: { type: 'boolean' } }, ['backup']),
  T('hub_logs', 'Read the hub\'s own logs: turns.log (every turn with its reply and tool calls), jobs.json or resume.log. Optional filter text and line count (default 20, max 200).', { which: { type: 'string' }, grep: { type: 'string' }, lines: { type: 'integer' } }),
  T('hub_config', 'Read and edit the hub\'s own small config files: action=list | get | set, file=<mcp.json|hooks.json|pairs.json|control.json|public_base>, key=<name>, value=<text or JSON>. Only those files are accepted; jobs.json and schedules.json are refused because the runtime writes them. Never for secrets.', { action: { type: 'string' }, file: { type: 'string' }, key: { type: 'string' }, value: { type: 'string' } }, ['action']),
  T('osv_audit', 'Check the hub\'s own npm dependencies against the OSV vulnerability database (no key needed). Optional path to a package.json; default is the hub\'s own. Returns the packages with known advisories and their OSV ids, or says none were found.', { path: { type: 'string' } }),
  T('persona', 'Read or write Arow\'s persona: the one part of the system prompt the owner controls, kept in data/SOUL.md and read into every turn. action=get | set, text=<the persona>. Use set when he says how Arow should talk or behave; it applies from the next turn with no deploy.', { action: { type: 'string' }, text: { type: 'string' } }, ['action']),
  T('hub_logout', 'Log a provider out by clearing its key from the hub\'s memory (the real logout, since keys live in memory after boot). No argument lists the keyed providers. The keys repo restores them on the next restart.', { provider: { type: 'string' } })
);

TOOLS5.push(
  T('mcp_add', 'Register an outside MCP server so its tools can be used: give it a short name, the command that starts it, and its arguments. It is started only when one of its tools is called.', { name: { type: 'string' }, cmd: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, note: { type: 'string' } }, ['name', 'cmd']),
  T('mcp_list', 'List the registered MCP servers (name, command, note). No arguments.'),
  T('mcp_tools', 'Start one MCP server, ask it what tools it has, and stop it again. Returns each tool name, description and input fields.', { server: { type: 'string' } }, ['server']),
  T('mcp_call', 'Call a tool on a registered MCP server and return its answer. The server is started for this one call and stopped after it.', { server: { type: 'string' }, tool: { type: 'string' }, args: { type: 'object' } }, ['server', 'tool']),
  T('mcp_remove', 'Forget a registered MCP server.', { server: { type: 'string' } }, ['server'])
);

TOOLS5.push(
  T('hook_add', 'Add a shell hook: an owner command the hub runs itself at a fixed moment. event = start (hub boot), turnEnd (after every reply) or jobDone (after a background job ends). The command gets AROW_EVENT and AROW_PAYLOAD (JSON) in its environment, runs in the work folder, and its output goes to hooks.log. Only add one when he asks for it.', { event: { type: 'string' }, cmd: { type: 'string' }, note: { type: 'string' } }, ['event', 'cmd']),
  T('hook_list', 'List the shell hooks: id, event, command, note, how many times it ran and the last exit code. No arguments.'),
  T('hook_remove', 'Remove a shell hook by its id.', { id: { type: 'string' } }, ['id']),
  T('hook_test', 'Run the hooks for one event right now (start, turnEnd or jobDone) and return each one\'s exit code and output.', { event: { type: 'string' } }, ['event']),
  T('pair_list', 'List DM pairing: people waiting for approval (code, id, name) and the ids already approved. No arguments.'),
  T('pair_approve', 'Approve one pairing code so that person can talk to Arow. Only when he says to.', { code: { type: 'string' } }, ['code']),
  T('pair_deny', 'Refuse one pairing code and forget the request.', { code: { type: 'string' } }, ['code']),
  T('webhook_add', 'Make a webhook endpoint: any service that POSTs to /hook/<id> on this hub becomes a turn for you, with the payload as the message. Returns the id and the full URL. Give it a name so you know what it is.', { name: { type: 'string' } }, ['name']),
  T('webhook_list', 'List the webhook endpoints (id, name, how many events arrived, last one). No arguments.'),
  T('webhook_remove', 'Delete a webhook endpoint by its id; its URL stops working immediately.', { id: { type: 'string' } }, ['id']),
  T('webhook_events', 'Show the newest payloads a webhook received (id optional, count default 5, max 20).', { id: { type: 'string' }, n: { type: 'integer' } }, []),
);

TOOLS5.push(
  T('hub_dump', 'A setup summary of this hub for support: versions, paths, which provider keys exist (names only, never values), the state files and their sizes, tool count, last backup, job and schedule counts.'),
  T('worktree_list', 'Audit the git worktrees under a repo path: every tree, its branch, its age and size, and whether its branch is already merged. Read-only.', { repo: { type: 'string' } }),
  T('worktree_prune', 'Remove git worktrees that are safe to drop (the branch is merged and nothing is uncommitted). Needs confirm=true.', { repo: { type: 'string' }, confirm: { type: 'boolean' } })
);

export const T5NAMES = new Set(TOOLS5.map((t) => t.function.name));

export function selfFacts(toolNames) {
  let s = '\n\nWHAT YOU HAVE RIGHT NOW (live, rebuilt every message; trust this over your memory of older chats):\n';
  try { const L = acctRead().filter((x) => !/test-entry-ignore/.test(x.note || '')); s += 'Your own accounts (names only, ' + L.length + '): ' + (L.map((x) => `${x.site} ${x.address} [${x.status}]`).join('; ') || 'none') + '.\n'; } catch {}
  s += 'YOUR OWN MAILBOX: you@example.com, the Gmail he connected for you. Use it on every signup and read the verification mail yourself in your own browser at mail.google.com (browser_open + browser_read; your profile keeps the login).\n';
  try { const a = fs.readFileSync((process.env.HUB_PW || '/home/container/pw') + '/mailtm.addr', 'utf8').trim(); if (a) s += 'Backup throwaway box, only if a site refuses the Gmail or the task needs a throwaway: ' + a + ' (mailtm_inbox / mailtm_read).\n'; } catch {}
  try { const ed = process.env.HUB_EXT || '/home/container/ext'; const E = fs.readdirSync(ed).filter((x) => fs.existsSync(path.join(ed, x, 'manifest.json'))).map((x) => { const m = JSON.parse(fs.readFileSync(path.join(ed, x, 'manifest.json'), 'utf8')); return String(m.name).slice(0, 30) + ' v' + m.version; }); s += 'Browser extensions installed (' + E.length + '): ' + (E.join(', ') || 'none') + '. You CAN add more yourself: ext_install (Web Store id or https crx/zip), ext_list, ext_remove, ext_open.\n'; } catch { s += 'You CAN add browser extensions yourself with ext_install.\n'; }
  s += 'Phone tunnel: off unless he turns it on. Tools you have (' + toolNames.length + '): ' + toolNames.join(', ') + '.\n';
  s += 'If he asks what you can do or have, answer from this block in Roman Hinglish. Never say you cannot do something that one of these tools does; if unsure, check the tool list first.';
  return s;
}

export function selfNote(text) {
  if (!/mail|inbox|signup|register|extension|account|paas|kya kar|what can you|can you|capab|tools/i.test(String(text))) return '';
  let s = '\n\n[hub note, live facts, newer than anything said earlier in this chat: ';
  s += 'your OWN mailbox for every signup and verification is you@example.com; read that mail yourself in your own browser at mail.google.com (your profile stays signed in) with browser_open and browser_read. Never name a temp address as your mailbox. ';
  try { const a = fs.readFileSync((process.env.HUB_PW || '/home/container/pw') + '/mailtm.addr', 'utf8').trim(); if (a) s += 'The throwaway box ' + a + ' is only a backup if a site refuses the Gmail. '; } catch {}
  try { const L = acctRead().filter((x) => !/test-entry-ignore/.test(x.note || '')); s += 'Your accounts: ' + L.map((x) => x.site + ' ' + x.address + ' [' + x.status + ']').join('; ') + '. '; } catch {}
  s += 'You CAN install browser extensions yourself (ext_install, ext_list, ext_remove, ext_open). Answer in Roman Hinglish, male forms.]';
  return s;
}
