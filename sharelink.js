// One-time signed links: how a free runner fetches a file that only exists on this hub.
//
// The farm can only fetch a public URL, and a work-dir file is not public. A link here is minted for
// exactly one file, expires in minutes, works once, and can be revoked the moment the job is over.
// The token is random, the path is fixed at mint time, and nothing else on the hub is reachable
// through it.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const links = new Map();   // token -> { abs, name, exp, used, size }
const DEFAULT_TTL = 600;   // seconds

// An expired link is kept for an hour so a late fetch is told it expired, not that it never existed.
const sweep = () => { const now = Date.now(); for (const [k, v] of links) if (v.exp + 3600000 <= now) links.delete(k); };

export function mintLink(root, filePath, { ttlSeconds = DEFAULT_TTL, name = '' } = {}) {
  sweep();
  const abs = path.resolve(root, String(filePath || ''));
  if (!abs.startsWith(path.resolve(root) + path.sep)) throw new Error('only a file inside the work dir can be shared');
  const st = fs.statSync(abs);            // throws if it is not there, which is the right answer
  if (!st.isFile()) throw new Error('only a file can be shared, not a folder');
  const token = crypto.randomBytes(24).toString('hex');
  const ttl = Math.max(5, Math.min(3600, Number(ttlSeconds) || DEFAULT_TTL));
  links.set(token, { abs, name: String(name || path.basename(abs)).slice(0, 120), exp: Date.now() + ttl * 1000, used: false, size: st.size });
  return { token, path: '/f/' + token, expires_in: ttl, size: st.size, name: String(name || path.basename(abs)) };
}

export const revokeLink = (token) => links.delete(String(token || ''));
export const liveLinkCount = () => { sweep(); return links.size; };

// The route. Returns true when it handled the request. A token is spent on the first successful read.
export async function shareRoute(req, res, u) {
  const m = /^\/f\/([a-f0-9]{48})$/.exec(u.pathname);
  if (!m) return false;
  const token = m[1];
  const rec = links.get(token);
  const gone = (code, why) => { res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(why + '\n'); return true; };
  if (!rec) return gone(404, 'no such link');
  if (rec.exp <= Date.now()) { links.delete(token); return gone(410, 'this link has expired'); }
  if (rec.used) return gone(410, 'this link has already been used once');
  if (req.method !== 'GET' && req.method !== 'HEAD') return gone(405, 'only GET');
  rec.used = true;                        // spent before the first byte leaves, so two fetches cannot race
  // the record stays (with used set) so a second fetch is told it was already used, not that it never existed
  try {
    const st = fs.statSync(rec.abs);
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(st.size),
      'Content-Disposition': 'attachment; filename="' + rec.name.replace(/["\\]/g, '') + '"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') return res.end(), true;
    fs.createReadStream(rec.abs).pipe(res);
    return true;
  } catch (e) {
    return gone(410, 'the file is gone');
  }
}

// The hub's own public base, the same one live_view uses.
export function publicBase() {
  try {
    const f = path.join(process.env.HUB_DATA || '', 'public_url');
    const u = fs.readFileSync(f, 'utf8').trim();
    if (/^https:\/\//.test(u)) return u.replace(/\/+$/, '');
  } catch {}
  const env = String(process.env.LIVE_BASE || '').trim();
  if (env) return env.replace(/\/+$/, '');
  return '';
}
