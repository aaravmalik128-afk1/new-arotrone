// The GPU queue: the hub enqueues a shell command, a Colab notebook (which has the T4) claims it, runs
// it, and posts the result back. No inbound connection to Colab is needed, which is the only way to
// drive a Colab runtime at all - there is no public API to start one.
import fs from 'node:fs';
import path from 'node:path';

const FILE = () => path.join(process.env.HUB_DATA || '/home/container/data', 'gpuqueue.json');
const read = () => { try { return JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch { return { jobs: [] }; } };
const write = (d) => { try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE() + '.tmp', JSON.stringify(d)); fs.renameSync(FILE() + '.tmp', FILE()); return true; } catch { return false; } };
const newId = () => 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function enqueue({ cmd, timeout_s = 600, note = '' } = {}) {
  const d = read();
  const job = { id: newId(), cmd: String(cmd || ''), note: String(note || '').slice(0, 200), timeout_s: Number(timeout_s) || 600, status: 'queued', created: new Date().toISOString(), worker: null, result: null };
  if (!job.cmd.trim()) return { error: 'cmd required' };
  d.jobs.push(job);
  // Keep the file small: finished jobs older than the last 30 are dropped.
  d.jobs = d.jobs.slice(-60);
  write(d);
  return { job };
}

export function next(worker = '') {
  const d = read();
  const job = d.jobs.find((j) => j.status === 'queued');
  if (!job) return { job: null };
  job.status = 'running'; job.worker = String(worker || 'colab').slice(0, 60); job.started = new Date().toISOString();
  write(d);
  return { job: { id: job.id, cmd: job.cmd, timeout_s: job.timeout_s } };
}

export function result({ id, code, stdout, stderr, gpu, ms } = {}) {
  const d = read();
  const job = d.jobs.find((j) => j.id === String(id));
  if (!job) return { error: 'no such job' };
  job.status = Number(code) === 0 ? 'done' : 'failed';
  job.result = { code: Number(code), stdout: String(stdout || '').slice(-8000), stderr: String(stderr || '').slice(-4000), gpu: String(gpu || '').slice(0, 120), ms: Number(ms) || null };
  job.finished = new Date().toISOString();
  write(d);
  return { job };
}

export const get = (id) => { const d = read(); return d.jobs.find((j) => j.id === String(id)) || null; };
export const list = (n = 10) => read().jobs.slice(-n);
