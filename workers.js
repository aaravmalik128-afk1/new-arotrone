// Worker servers: other boxes Arow created that join the hub and take jobs from it.
// A worker connects OUT to the hub (long-poll), so a free host needs no open port.
// A worker token can only take and report jobs. It can never read users, memory, keys or the vault.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
const dir = () => path.join(process.env.HUB_DATA || '/home/container/data', 'hubmem');
const wfile = () => path.join(dir(), 'workers.json');
const tfile = () => path.join(dir(), 'worker-tokens.json');
const LIVE_MS = 60000; // a worker with no heartbeat for a minute is dead for scheduling
let W = new Map(); // id -> worker
const sha = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, v) => { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 1)); } catch (e) { console.log('workers write err', String(e.message).slice(0, 90)); } };

export function loadWorkers() {
  const list = readJson(wfile(), []);
  W = new Map(list.map((w) => [w.id, w]));
  return W.size;
}
export function saveWorkers() { writeJson(wfile(), [...W.values()]); }
export const workerList = () => [...W.values()].map((w) => ({ ...w, live: Date.now() - (w.seen || 0) < LIVE_MS }));
export const liveWorkers = () => workerList().filter((w) => w.live);
export const workerCount = () => liveWorkers().length;

// Arow mints a token itself and keeps it in its own vault; the hub only stores its hash.
export function mintToken(label) {
  const t = crypto.randomBytes(24).toString('base64url');
  const all = readJson(tfile(), {});
  all[sha(t)] = { label: String(label || '').slice(0, 40), at: Date.now() };
  writeJson(tfile(), all);
  return t;
}
export function checkToken(t) { const all = readJson(tfile(), {}); const e = all[sha(t)]; return e ? e.label : null; }
export function revokeToken(t) { const all = readJson(tfile(), {}); delete all[sha(t)]; writeJson(tfile(), all); }

export function registerWorker({ label, token, info = {} }) {
  const id = crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 12);
  const w = { id, label: String(label || info.host || id).slice(0, 40), at: W.get(id)?.at || Date.now(), seen: Date.now(), jobs: 0, info: { cpu: info.cpu || '', mem: info.mem || '', host: info.host || '', node: info.node || '' }, state: 'idle' };
  W.set(id, w); saveWorkers(); return w;
}
export function heartbeat(id, info = {}) {
  const w = W.get(id); if (!w) return null;
  w.seen = Date.now(); w.state = info.state || w.state; w.jobs = Number(info.jobs || 0);
  if (info.cpu) w.info.cpu = info.cpu; if (info.mem) w.info.mem = info.mem;
  saveWorkers(); return w;
}
// hand one queued remote job to a worker; returns null when there is nothing to do
export function takeJob(workerId, jobs) {
  for (const j of jobs.values()) {
    if (j.status === 'queued' && j.remote && !j.worker) { j.worker = workerId; j.workerAt = Date.now(); return { id: j.id, task: j.task, owner: j.owner }; }
  }
  return null;
}
export function reportJob(workerId, jobId, patch, jobs) {
  const j = jobs.get(String(jobId)); if (!j) return null;
  if (j.worker && j.worker !== workerId) return null; // only the assigned worker may report
  if (patch.step !== undefined) j.step = patch.step;
  if (patch.last) j.last = String(patch.last).slice(0, 120);
  if (patch.status) { j.status = patch.status; if (patch.summary) j.summary = String(patch.summary).slice(0, 2000); j.secs = Math.round((Date.now() - j.t0) / 1000); }
  const w = W.get(workerId); if (w) { w.seen = Date.now(); if (patch.status) { w.state = 'idle'; w.jobs = Math.max(0, w.jobs - 1); } saveWorkers(); }
  return j;
}
// A worker that stops heartbeating must not leave its job looking alive.
export function reapDeadWorkers(jobs) {
  const now = Date.now(); let changed = 0;
  for (const w of W.values()) {
    if (now - (w.seen || 0) < LIVE_MS) continue;
    w.state = 'dead';
    for (const j of jobs.values()) {
      if (j.worker === w.id && (j.status === 'running' || j.status === 'queued')) {
        j.status = 'interrupted'; j.summary = 'worker ' + w.label + ' went offline mid-job; outcome unknown, not retried'; changed++;
      }
    }
  }
  if (changed) saveWorkers();
  return changed;
}
