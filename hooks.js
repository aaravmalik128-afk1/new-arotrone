// Shell hooks: the owner's own commands, run at a fixed point in the hub's life.
// Deliberately not a tool the model can add on its own: a hook runs a shell command, so only the owner's
// own words (through the admin tools) put one there.
import fs from 'node:fs'; import path from 'node:path'; import { execFile } from 'node:child_process'; import { touchState } from './state.js';
const DATA = () => process.env.HUB_DATA || '/home/container/data';
const HM = () => path.join(DATA(), 'hubmem');
const FILE = () => path.join(HM(), 'hooks.json');
const LOG = () => path.join(HM(), 'hooks.log');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
export const EVENTS = ['start', 'turnEnd', 'jobDone'];
const load = () => { const d = readJson(FILE(), { hooks: [] }); return Array.isArray(d?.hooks) ? d : { hooks: [] }; };
const save = (d) => { try { fs.mkdirSync(HM(), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(d, null, 1)); touchState(); } catch (e) { console.log('hooks save err', String(e.message).slice(0, 80)); } };
export const listHooks = () => load().hooks;
export function addHook({ event, cmd, note = '' } = {}) {
  const ev = String(event || '').trim();
  if (!EVENTS.includes(ev)) return { error: 'event must be one of ' + EVENTS.join(', ') };
  const c = String(cmd || '').trim();
  if (!c) return { error: 'cmd is required (the shell command to run)' };
  const d = load(); const id = 'hk_' + Math.random().toString(36).slice(2, 8);
  d.hooks.push({ id, event: ev, cmd: c.slice(0, 500), note: String(note).slice(0, 120), created: new Date().toISOString(), runs: 0 });
  save(d);
  return { id, event: ev };
}
export function removeHook(id) {
  const d = load(); const before = d.hooks.length;
  d.hooks = d.hooks.filter((h) => h.id !== String(id || ''));
  save(d);
  return before !== d.hooks.length;
}
// Fire and forget: a hook must never hold up a reply or a job. Payload goes in AROW_PAYLOAD as JSON.
export async function runHooks(event, payload = {}) {
  const hits = listHooks().filter((h) => h.event === event);
  const done = [];
  for (const h of hits) {
    const r = await new Promise((res) => execFile('/bin/sh', ['-c', h.cmd], {
      cwd: process.env.HUB_WORK || '/home/container/work', timeout: 20000, maxBuffer: 1e6,
      env: { ...process.env, AROW_EVENT: event, AROW_PAYLOAD: JSON.stringify(payload).slice(0, 4000) },
    }, (e, so, se) => res({ code: e?.code ?? 0, out: (String(so) + String(se)).trim().slice(-1500) })));
    try { fs.appendFileSync(LOG(), JSON.stringify({ ts: new Date().toISOString(), id: h.id, event, code: r.code, out: r.out.slice(0, 500) }) + '\n'); } catch {}
    const d = load(); const cur = d.hooks.find((x) => x.id === h.id); if (cur) { cur.runs = (cur.runs || 0) + 1; cur.lastAt = new Date().toISOString(); cur.lastCode = r.code; save(d); }
    done.push({ id: h.id, event, code: r.code, out: r.out });
  }
  return done;
}
export const hookLine = (h) => `${h.id}  ${h.event}  ${h.cmd}${h.note ? '  (' + h.note + ')' : ''}  runs ${h.runs || 0}${h.lastCode !== undefined ? ' last exit ' + h.lastCode : ''}`;
