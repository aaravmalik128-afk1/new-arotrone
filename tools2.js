// Extra tools: web search (Bing HTML, no key), documents (PDF/Excel/CSV/text), code run, timers, send file.
import fs from 'node:fs'; import path from 'node:path'; import { createRequire } from 'node:module'; import { execFile } from 'node:child_process';
const BRD = () => process.env.HUB_BR || '/home/container/br';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const strip = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/&#x?([0-9a-f]+);/gi, (m, n) => { try { return String.fromCodePoint(/^&#x/i.test(m) ? parseInt(n, 16) : parseInt(n, 10)); } catch { return ''; } }).replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
function unbing(u) { u = u.replace(/&amp;/g, '&'); try { const p = new URL(u); const v = p.searchParams.get('u'); if (v && v.startsWith('a1')) return Buffer.from(v.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'); } catch {} return u; }
export async function webSearch({ query, limit = 8 }) {
  const variants = ['&cc=us&mkt=en-US', '&cc=in&mkt=en-IN', '&mkt=en-GB&form=QBLH'];
  let lastErr = '';
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch('https://www.bing.com/search?setlang=en&q=' + encodeURIComponent(query) + variants[i], { headers: { 'user-agent': UA, 'accept-language': 'en', 'accept': 'text/html' }, signal: AbortSignal.timeout(20000) });
      if (!r.ok) { lastErr = 'status ' + r.status; await new Promise((x) => setTimeout(x, 1500)); continue; }
      const h = await r.text(); const out = [];
      for (const m of h.matchAll(/<li class="b_algo"[\s\S]*?<\/li>/g)) { const b = m[0]; const a = /<h2[^>]*><a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(b); if (!a) continue; const sn = /<p[^>]*>([\s\S]*?)<\/p>/.exec(b); out.push(`${out.length + 1}. ${strip(a[2])}\n   ${unbing(a[1])}\n   ${strip(sn?.[1]).slice(0, 220)}`); if (out.length >= limit) break; }
      if (out.length) return out.join('\n');
      lastErr = 'no results parsed'; await new Promise((x) => setTimeout(x, 1500));
    } catch (e) { lastErr = e.message.slice(0, 60); }
  }
  return 'error: web_search failed after 3 tries (' + lastErr + '). Try browser_open on https://www.bing.com/search?q=... or search a specific site (wikipedia, github) with read_page.';
}
const safe = (root, p) => { const f = path.resolve(root, p); if (f !== root && !f.startsWith(root + path.sep)) throw new Error('path outside work dir'); return f; };
export async function readDocument({ path: p, url, sheet }, root) {
  let file;
  if (url) { const r = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(40000) }); if (!r.ok) return 'error: download status ' + r.status; const ext = (path.extname(new URL(url).pathname) || (/pdf/.test(r.headers.get('content-type') || '') ? '.pdf' : '.bin')); file = path.join(root, 'downloads', 'dl_' + Date.now() + ext); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, Buffer.from(await r.arrayBuffer())); }
  else file = safe(root, p);
  const ext = path.extname(file).toLowerCase(); const req = createRequire(BRD() + '/');
  if (ext === '.pdf') { let pp; try { pp = req('pdf-parse/lib/pdf-parse.js'); } catch { return 'error: pdf support not installed yet, try again in a minute'; } const d = await pp(fs.readFileSync(file)); return `PDF ${d.numpages} pages (saved ${path.relative(root, file)})\n` + d.text.replace(/\n{3,}/g, '\n\n').slice(0, 9000); }
  if (['.xlsx', '.xls', '.ods'].includes(ext)) { let X; try { X = req('xlsx'); } catch { return 'error: excel support not installed yet, try again in a minute'; } const wb = X.readFile(file); const names = wb.SheetNames; const sn = sheet && names.includes(sheet) ? sheet : names[0]; return `sheets: ${names.join(', ')} (showing "${sn}")\n` + X.utils.sheet_to_csv(wb.Sheets[sn]).slice(0, 9000); }
  if (['.csv', '.txt', '.md', '.json', '.html', '.py', '.js', '.log'].includes(ext)) return fs.readFileSync(file, 'utf8').slice(0, 9000);
  return 'error: unsupported file type ' + ext;
}
export async function downloadFile({ url, name }, root) {
  const r = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(90000) });
  if (!r.ok) return 'error: download status ' + r.status;
  const len = Number(r.headers.get('content-length') || 0); if (len > 60e6) return 'error: file larger than 60 MB, not downloaded';
  const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 60e6) return 'error: file larger than 60 MB';
  let fn = (name || path.basename(new URL(r.url).pathname) || 'download.bin').replace(/[^\w.\- ]/g, '_').slice(0, 80) || 'download.bin';
  const f = safe(root, 'downloads/' + fn); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf);
  return `downloaded to downloads/${fn}: ${buf.length} bytes, content-type ${r.headers.get('content-type') || '?'}, starts with ${JSON.stringify(buf.subarray(0, 8).toString('latin1'))}`;
}
export async function runCode({ language = 'node', code }, root, env) {
  const lang = /^py/i.test(language) ? 'py' : 'js'; const dir = path.join(root, '.run'); fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, 'c' + Date.now() + (lang === 'py' ? '.py' : '.mjs')); fs.writeFileSync(f, lang === 'js' ? "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);\n" + code : code);
  return await new Promise((res) => execFile(lang === 'py' ? 'python3' : 'node', [f], { cwd: root, timeout: 60000, maxBuffer: 1 << 20, env: { ...env, NODE_PATH: BRD() + '/node_modules' } }, (e, so, se) => res(((so || '') + (se || '') + (e && !so && !se ? 'error: ' + e.message : '') + (e?.killed ? '\n[timeout 60s]' : '')).slice(-5000) || '(no output)')));
}
export async function sendFile({ path: p }, root, session) {
  const f = safe(root, p); if (!fs.existsSync(f)) return 'error: file not found'; const st = fs.statSync(f); if (st.size > 45e6) return 'error: file too big (>45 MB)';
  const buf = fs.readFileSync(f); for (const fn of session?.fileListeners || []) await fn(buf, path.basename(f)); return `sent ${path.basename(f)} (${st.size} bytes) to him`;
}
// timers
export function armTimer(session, t) { const ms = Math.max(1000, t.at - Date.now()); t.h = setTimeout(() => { session.timers = (session.timers || []).filter((x) => x.id !== t.id); for (const f of session.listeners || []) f('Timer: ' + t.text, { id: 't' + t.id }); session.persist?.(); }, Math.min(ms, 2 ** 31 - 1)); }
export function timerTool(name, a, session) {
  session.timers ||= [];
  if (name === 'set_timer') { const min = Number(a.minutes); if (!(min > 0)) return 'error: minutes must be > 0'; session.tseq = (session.tseq || 0) + 1; const t = { id: session.tseq, at: Date.now() + Math.round(min * 60000), text: String(a.text || 'timer').slice(0, 300) }; session.timers.push(t); armTimer(session, t); session.persist?.(); return `timer #${t.id} set for ${min} min (fires at ${new Date(t.at).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })} IST)`; }
  if (name === 'list_timers') return session.timers.map((t) => `#${t.id} in ${Math.max(0, Math.round((t.at - Date.now()) / 60000))} min: ${t.text}`).join('\n') || 'no timers';
  if (name === 'cancel_timer') { const t = session.timers.find((x) => String(x.id) === String(a.id).replace('#', '')); if (!t) return 'error: no such timer'; clearTimeout(t.h); session.timers = session.timers.filter((x) => x !== t); session.persist?.(); return 'cancelled'; }
}
export const TOOLS2 = [
  { name: 'web_search', description: 'Search the web (Bing results, no key). Returns title, URL, snippet for the top results. Then use read_page/browser tools to open a result. Snippets are not proof; open the page before claiming what it says.', parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer' } }, required: ['query'] } },
  { name: 'read_document', description: 'Read a PDF, Excel (.xlsx), CSV or text file from the work dir (path) or download one from a URL. Returns extracted text/CSV.', parameters: { type: 'object', properties: { path: { type: 'string' }, url: { type: 'string' }, sheet: { type: 'string' } } } },
  { name: 'run_code', description: 'Run a short program (node or python) in the work dir and return its output (60 s limit). For calculations, data processing, generating files.', parameters: { type: 'object', properties: { language: { type: 'string', description: 'node or python' }, code: { type: 'string' } }, required: ['code'] } },
  { name: 'download_file', description: 'Download any file (PDF, zip, image, video...) from a URL into the work dir (downloads/). Max 60 MB. Use this instead of http_get for binary files. Returns real size and type.', parameters: { type: 'object', properties: { url: { type: 'string' }, name: { type: 'string' } }, required: ['url'] } },
  { name: 'send_file', description: 'Send a file from the work dir to him in chat (Telegram document / web download).', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'set_timer', description: 'Set a reminder/timer: after N minutes he gets a message with the text.', parameters: { type: 'object', properties: { minutes: { type: 'number' }, text: { type: 'string' } }, required: ['minutes', 'text'] } },
  { name: 'list_timers', description: 'List pending timers.', parameters: { type: 'object', properties: {} } },
  { name: 'cancel_timer', description: 'Cancel a timer by id.', parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } },
].map((t) => ({ type: 'function', function: t }));
export const T2NAMES = new Set(TOOLS2.map((t) => t.function.name));
export async function tool2(name, a, ctx) {
  if (name === 'web_search') return await webSearch(a);
  if (name === 'read_document') return await readDocument(a, ctx.root);
  if (name === 'run_code') return await runCode(a, ctx.root, ctx.env);
  if (name === 'download_file') return await downloadFile(a, ctx.root);
  if (name === 'send_file') return await sendFile(a, ctx.root, ctx.session);
  return timerTool(name, a, ctx.session);
}
