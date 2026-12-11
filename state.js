// Durable state: everything Arow learns about itself and its users lives in the private repo
// (example-org/hub-memory), so a restart, a wiped container or a fresh clone loses nothing.
// Restored at startup before any session is used; synced in the background when it changes.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { read as gread, write as gwrite } from './gitstore.js';
const FILE = () => process.env.HUB_STATE_FILE || 'state.json';
const DATA = () => process.env.HUB_DATA || '/home/container/data';
const pat = () => globalThis.__HUBPAT;
const H = () => ({ Authorization: `Bearer ${pat()}`, 'User-Agent': 'aihub', Accept: 'application/vnd.github+json' });
let sha = null, timer = null, dirty = false, syncing = false;
export const stateInfo = () => ({ file: FILE(), sha: sha ? sha.slice(0, 8) : null, dirty, syncing });
const rd = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const wr = (f, o) => { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)); return true; } catch (e) { console.log('state write err', String(e.message).slice(0, 80)); return false; } };
const names = (d, ext) => { try { return fs.readdirSync(d).filter((x) => x.endsWith(ext)); } catch { return []; } };

export function snapshot() {
  const ud = path.join(DATA(), 'users'), pd = path.join(DATA(), 'plugins'), sd = path.join(DATA(), 'skills');
  const users = {}; for (const f of names(ud, '.json')) if (f !== 'index.json') { const o = rd(path.join(ud, f), null); if (o) users[f.replace(/\.json$/, '')] = o; }
  const plugins = {}; for (const f of names(pd, '.mjs')) { try { plugins[f] = fs.readFileSync(path.join(pd, f), 'utf8'); } catch {} }
  const skills = {}; for (const f of names(sd, '.md')) { try { skills[f] = fs.readFileSync(path.join(sd, f), 'utf8'); } catch {} }
  return { v: 1, saved: new Date().toISOString(), users_index: rd(path.join(ud, 'index.json'), {}), users, plugins, skills };
}
const fingerprint = () => crypto.createHash('sha1').update(JSON.stringify(snapshot())).digest('hex');
let lastFp = '';

async function put(text) {
  try { await gwrite({ [FILE()]: text }, 'state ' + new Date().toISOString().slice(0, 16)); sha = 'git'; return true; }
  catch (e) { console.log('state save err', String(e.message).slice(0, 140)); return false; }
}
export async function syncNow() {
  if (!pat() || syncing) return false;
  const fp = fingerprint(); if (fp === lastFp) { dirty = false; return true; }
  syncing = true;
  try {
    let ok = await put(JSON.stringify(snapshot()));
    if (!ok) { await new Promise((r) => setTimeout(r, 1500)); ok = await put(JSON.stringify(snapshot())); }
    if (ok) { lastFp = fp; dirty = false; }
    return ok;
  } catch (e) { console.log('state save err', String(e.message).slice(0, 100)); return false; }
  finally { syncing = false; }
}

export function touchState() { dirty = true; }
export function startSync(ms = 90000) {
  clearInterval(timer);
  timer = setInterval(() => { if (dirty) syncNow().catch(() => {}); }, ms);
  if (timer.unref) timer.unref();
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { syncNow().finally(() => process.exit(0)); setTimeout(() => process.exit(0), 2500); });
  process.on('beforeExit', () => { if (dirty) syncNow().catch(() => {}); });
  return true;
}

export async function restore() {
  const out = { users: 0, plugins: 0, skills: 0, ok: false };
  if (!pat()) { out.error = 'no git token'; return out; }
  let s; try { const txt = await gread(FILE()); if (!txt) return out; s = JSON.parse(txt); } catch (e) { out.error = 'read ' + String(e.message).slice(0, 80); return out; }
  const ud = path.join(DATA(), 'users'), pd = path.join(DATA(), 'plugins'), sd = path.join(DATA(), 'skills');
  // merge, never clobber local data that is newer or missing from the snapshot
  const localIdx = rd(path.join(ud, 'index.json'), {});
  const merged = { ...(s.users_index || {}), ...localIdx };
  if (Object.keys(merged).length) wr(path.join(ud, 'index.json'), merged);
  for (const [id, data] of Object.entries(s.users || {})) {
    const f = path.join(ud, id.replace(/[^0-9A-Za-z_-]/g, '') + '.json');
    const local = rd(f, null);
    const pick = (local && (local.saved || '') > (data.saved || '')) ? local : data;
    if (wr(f, pick)) out.users++;
    if (!merged[id]) merged[id] = { id, role: 'user', msgs: 0, first: pick.saved || '', last: pick.saved || '' };
  }
  if (Object.keys(merged).length) wr(path.join(ud, 'index.json'), merged);
  for (const [name, code] of Object.entries(s.plugins || {})) {
    const f = path.join(pd, path.basename(name));
    try { if (!fs.existsSync(f)) { fs.mkdirSync(pd, { recursive: true }); fs.writeFileSync(f, code); } out.plugins++; } catch {}
  }
  for (const [name, text] of Object.entries(s.skills || {})) {
    const f = path.join(sd, path.basename(name));
    try { if (!fs.existsSync(f)) { fs.mkdirSync(sd, { recursive: true }); fs.writeFileSync(f, text); } out.skills++; } catch {}
  }
  lastFp = fingerprint(); out.ok = true; out.saved = s.saved;
  return out;
}
