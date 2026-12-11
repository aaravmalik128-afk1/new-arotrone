// Persistent chat history + long-term facts, stored in a private GitHub repo file (no secrets allowed).
import { read, write } from './gitstore.js';
import fs from 'node:fs'; import path from 'node:path';
const FILE = 'memory.json';
const pat = () => globalThis.__HUBPAT;
// Without a git token (local runs, tests, or a hub whose token was rotated away) memory still has
// to survive a restart, so it falls back to a file in the data dir instead of silently dropping writes.
const LOCAL = () => path.join(process.env.HUB_DATA || '/home/container/data', FILE);
const localRead = () => { try { return fs.readFileSync(LOCAL(), 'utf8'); } catch { return null; } };
const localWrite = (data) => { try { fs.mkdirSync(path.dirname(LOCAL()), { recursive: true }); fs.writeFileSync(LOCAL(), JSON.stringify(data)); } catch (e) { console.log('mem local save err', String(e.message).slice(0, 100)); } };
const H = () => ({ Authorization: `Bearer ${pat()}`, 'User-Agent': 'aihub', Accept: 'application/vnd.github+json' });
const SECRET = /(ghp_|github_pat_|gsk_|nvapi-|sk-or-|AIza|\b\d{8,10}:[A-Za-z0-9_-]{30,}|password\s*[:=]|api[_ -]?key\s*[:=])/i;
let sha = null; let timer = null; let dirty = false;
export async function loadMem() {
  if (!pat()) { const txt = localRead(); if (!txt) return { facts: [], profile: [], history: [] }; try { const m = JSON.parse(txt); return { facts: m.facts || [], profile: m.profile || [], history: m.history || [], timers: m.timers || [] }; } catch { return { facts: [], profile: [], history: [] }; } }
  try {
    const txt = await read(FILE);
    if (!txt) return { facts: [], profile: [], history: [] };
    const m = JSON.parse(txt);
    return { facts: m.facts || [], profile: m.profile || [], history: m.history || [], timers: m.timers || [] };
  } catch (e) { console.log('mem load err', String(e.message).slice(0, 120)); return { facts: [], history: [] }; }
}
export const okFact = (f) => !SECRET.test(f);
async function push(data) { if (!pat()) { localWrite(data); return; } await write({ [FILE]: JSON.stringify(data) }, 'mem'); }
// Callers have to know whether the write landed: a console.log inside a catch is not error handling.
// Returns { ok: true } on a completed write, { ok: false, error } on a failed one, { ok: true, deferred }
// when the write is still queued behind the debounce.
export function saveMem(getData, now = false) {
  dirty = true;
  clearTimeout(timer);
  const go = async () => {
    if (!dirty) return { ok: true };
    dirty = false;
    try { await push(getData()); return { ok: true }; }
    catch (e) { console.log('mem save err', e.message); dirty = true; return { ok: false, error: String(e.message || e) }; }
  };
  if (now) return go();
  timer = setTimeout(go, 700);
  return Promise.resolve({ ok: true, deferred: true });
}
