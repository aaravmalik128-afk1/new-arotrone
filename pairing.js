// DM pairing: an id that has never talked to Arow gets a code, and the owner approves it before the bot
// answers. Every user already on the hub is approved once at boot, so nobody who was already talking to
// Arow is locked out by this.
import fs from 'node:fs'; import path from 'node:path'; import { touchState } from './state.js';
const DATA = () => process.env.HUB_DATA || '/home/container/data';
const HM = () => path.join(DATA(), 'hubmem');
const FILE = () => path.join(HM(), 'pairs.json');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const load = () => { const d = readJson(FILE(), {}); return { approved: d.approved || {}, pending: d.pending || {} }; };
const save = (d) => { try { fs.mkdirSync(HM(), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(d, null, 1)); touchState(); } catch (e) { console.log('pairs save err', String(e.message).slice(0, 80)); } };
const code6 = () => String(Math.floor(100000 + Math.random() * 900000));
export const isApproved = (id) => !!load().approved[String(id)];
export const listPairs = () => { const d = load(); return { approved: Object.entries(d.approved).map(([id, v]) => ({ id, ...v })), pending: Object.entries(d.pending).map(([code, v]) => ({ code, ...v })) }; };
// Existing users predate pairing, so they are approved by definition, not asked to pair again.
export function approveExisting() {
  const d = load(); let added = 0;
  try {
    const idx = readJson(path.join(DATA(), 'users', 'index.json'), {});
    for (const id of Object.keys(idx)) if (id && !d.approved[id]) { d.approved[id] = { at: new Date().toISOString(), name: idx[id].name || '', migrated: true }; added++; }
  } catch {}
  if (added) save(d);
  return added;
}
// One pending code per person: asking twice must not mint a second code the owner then approves by mistake.
export function requestPair({ id, name = '', username = '' } = {}) {
  const key = String(id || ''); const d = load();
  for (const [code, v] of Object.entries(d.pending)) if (String(v.id) === key) return { code, isNew: false };
  let code = code6(); for (let i = 0; i < 5 && d.pending[code]; i++) code = code6();
  d.pending[code] = { id: key, name: String(name).slice(0, 60), username: String(username).slice(0, 40), at: new Date().toISOString() };
  save(d);
  return { code, isNew: true };
}
export function approvePair(code) {
  const d = load(); const p = d.pending[String(code || '').trim()];
  if (!p) return { error: 'no pending request with that code' };
  delete d.pending[String(code).trim()];
  d.approved[p.id] = { at: new Date().toISOString(), name: p.name || '', username: p.username || '' };
  save(d);
  return { id: p.id, name: p.name || '', username: p.username || '' };
}
export function denyPair(code) {
  const d = load(); const k = String(code || '').trim(); const p = d.pending[k];
  if (!p) return { error: 'no pending request with that code' };
  delete d.pending[k]; save(d);
  return { id: p.id };
}
// The whole decision in one place, so the bot only has to act on it and the same function can be run
// against the live hub to prove the gate.
export function gate({ id, name = '', username = '' } = {}) {
  const key = String(id || '');
  if (!key) return { allow: false, reason: 'no id' };
  if (isApproved(key)) return { allow: true };
  const r = requestPair({ id: key, name, username });
  return { allow: false, code: r.code, isNew: r.isNew };
}
export const pairLine = (p) => `code ${p.code}  id ${p.id}  ${p.name || '?'}${p.username ? ' @' + p.username : ''}  asked ${String(p.at).slice(0, 16)}`;
