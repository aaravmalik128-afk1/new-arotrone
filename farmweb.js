// Browser-farm endpoints for GitHub Actions runners. Auth: X-Farm-Token (separate from the owner link). Blobs are AES-256-GCM ciphertext made on the runner; the hub never needs the key to store them.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto'; import { execFile } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const DIR = path.join(process.env.HUB_DATA || '/home/container/data', 'farm'); fs.mkdirSync(DIR, { recursive: true });
const HELPER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'py', 'helper.py');
const PYD = process.env.HUB_PY || '/home/container/py';
export const results = new Map();
export const vids = new Map(); // tag -> spec+assets json (GET by runner)
export const vres = new Map(); // tag -> {ts, mp4, meta} // tag -> {ts, blob(base64)}
const eq = (a, b) => { a = Buffer.from(String(a)); b = Buffer.from(String(b)); return a.length === b.length && b.length > 0 && crypto.timingSafeEqual(a, b); };
const reg = (args) => new Promise((res) => execFile('python3', [HELPER, 'farm', ...args], { env: { ...process.env, PYTHONPATH: PYD + '/lib' }, timeout: 20000 }, (e, so) => res(e ? 'ERROR ' + e.message : String(so).trim())));
export const registry = reg;
export const sq = new Map(); // id -> {ts, task, result}
const read = async (req, max) => { const c = []; let n = 0; for await (const x of req) { n += x.length; if (n > max) return null; c.push(x); } return Buffer.concat(c); };
export async function farmWeb(req, res, u) {
  if (!u.pathname.startsWith('/farm/')) return false;
  const TOK = globalThis.__HUBKEYS?.farmtoken || '';
  if (!eq(req.headers['x-farm-token'] || '', TOK)) { res.writeHead(403); res.end('no'); return true; }
  if (u.pathname === '/farm/sq' && req.method === 'GET') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify([...sq].filter(([, v]) => !v.result).map(([id, v]) => ({ id, ts: v.ts, task: v.task })))); return true; }
  const ms = u.pathname.match(/^\/farm\/sq\/([a-z0-9-]{1,40})$/);
  if (ms && req.method === 'PUT') { const b = await read(req, 1e6); const v = sq.get(ms[1]); if (!b || !v) { res.writeHead(404); res.end(); return true; } v.result = b.toString('utf8').slice(0, 4000); res.writeHead(200); res.end('ok'); return true; }
  const mv = u.pathname.match(/^\/farm\/(vid|vresult)\/([a-z0-9-]{1,40})$/);
  if (mv) {
    const [, k2, id2] = mv;
    if (k2 === 'vid' && req.method === 'GET') { const v = vids.get(id2); if (!v) { res.writeHead(404); res.end(); return true; } res.writeHead(200, { 'content-type': 'application/json' }); res.end(v.json); return true; }
    if (k2 === 'vid' && req.method === 'PUT') { const b = await read(req, 20e6); if (!b) { res.writeHead(413); res.end(); return true; } vids.set(id2, { ts: Date.now(), json: b.toString('utf8') }); res.writeHead(200); res.end('ok'); return true; }
    if (k2 === 'vresult' && req.method === 'PUT') { const b = await read(req, 45e6); if (!b) { res.writeHead(413); res.end(); return true; } let meta = {}; try { meta = JSON.parse(Buffer.from(String(req.headers['x-meta'] || ''), 'base64').toString()); } catch {} vres.set(id2, { ts: Date.now(), mp4: b, meta }); for (const [k, v] of vres) if (Date.now() - v.ts > 7200e3) vres.delete(k); res.writeHead(200); res.end('ok'); return true; }
    if (k2 === 'vresult' && req.method === 'GET') { const v = vres.get(id2); if (!v || !v.mp4.length) { res.writeHead(404); res.end(); return true; } res.writeHead(200, { 'content-type': 'video/mp4' }); res.end(v.mp4); return true; }
    res.writeHead(405); res.end(); return true;
  }
  const m = u.pathname.match(/^\/farm\/(state|result)\/([a-z0-9-]{1,40})$/); if (!m) { res.writeHead(404); res.end(); return true; }
  const [, kind, id] = m;
  if (kind === 'state') {
    const f = path.join(DIR, id + '.enc');
    if (req.method === 'GET') { if (!fs.existsSync(f)) { res.writeHead(404); res.end(); return true; } res.writeHead(200, { 'content-type': 'application/octet-stream' }); res.end(fs.readFileSync(f)); return true; }
    if (req.method === 'PUT') { const b = await read(req, 30e6); if (!b || !b.length) { res.writeHead(413); res.end(); return true; } fs.writeFileSync(f + '.tmp', b); fs.renameSync(f + '.tmp', f); let meta = {}; try { meta = JSON.parse(Buffer.from(req.headers['x-farm-meta'] || '', 'base64').toString() || '{}'); } catch {} await reg(['touch', id, String(b.length), JSON.stringify(meta).slice(0, 2000)]); res.writeHead(200); res.end('ok'); return true; }
  }
  if (kind === 'result' && req.method === 'PUT') { const b = await read(req, 8e6); if (!b) { res.writeHead(413); res.end(); return true; } results.set(id, { ts: Date.now(), blob: b.toString('utf8') }); for (const [k, v] of results) if (Date.now() - v.ts > 3600e3) results.delete(k); res.writeHead(200); res.end('ok'); return true; }
  res.writeHead(405); res.end(); return true;
}
export const decrypt = (b64) => { const k = Buffer.from(globalThis.__HUBKEYS.farmkey, 'base64'); const b = Buffer.from(b64, 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', k, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); };
export const encrypt = (txt) => { const k = Buffer.from(globalThis.__HUBKEYS.farmkey, 'base64'); const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', k, iv); const ct = Buffer.concat([c.update(txt, 'utf8'), c.final()]); return Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64'); };
