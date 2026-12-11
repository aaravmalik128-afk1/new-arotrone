// Worker server agent: joins a hub, takes jobs from it, runs them on THIS box, reports back.
// The hub keeps the model keys; this process asks the hub for completions and runs the tools locally.
// It never receives the hub's keys, other users' memory, or the hub's vault.
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { exec } from 'node:child_process';

const HUB = (process.env.HUB_URL || '').replace(/\/$/, '');
const TOK = process.env.WORKER_TOKEN || '';
const LABEL = process.env.WORKER_LABEL || os.hostname();
const WORK = process.env.WORKER_WORK || path.join(process.env.HOME || '/tmp', 'worker');
const MAX_STEPS = Number(process.env.WORKER_MAX_STEPS || 20);
if (!HUB || !TOK) { console.log('worker: set HUB_URL and WORKER_TOKEN'); process.exit(1); }
fs.mkdirSync(WORK, { recursive: true });

const api = async (p, body) => {
  const r = await fetch(HUB + p, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + TOK }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); try { return JSON.parse(t); } catch { return { raw: t, status: r.status }; }
};

const sh = (cmd, ms = 60000) => new Promise((res) => exec(String(cmd).slice(0, 4000), { timeout: ms, cwd: WORK, maxBuffer: 8e6 }, (e, so, se) => res(`code ${e && e.code !== undefined ? e.code : 0}\n${String(so || '').slice(-6000)}${se ? '\nERR ' + String(se).slice(-2000) : ''}`)));

const TOOLS = [
  { type: 'function', function: { name: 'run_shell', description: 'Run a shell command in the worker work dir.', parameters: { type: 'object', properties: { cmd: { type: 'string' } }, required: ['cmd'] } } },
  { type: 'function', function: { name: 'write_file', description: 'Write a text file.', parameters: { type: 'object', properties: { path: { type: 'string' }, text: { type: 'string' } }, required: ['path', 'text'] } } },
  { type: 'function', function: { name: 'read_file', description: 'Read a text file.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'http_get', description: 'Fetch a URL as text.', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } } },
  { type: 'function', function: { name: 'finish', description: 'Give the final factual summary in Roman Hinglish.', parameters: { type: 'object', properties: { summary: { type: 'string' } }, required: ['summary'] } } },
];

async function runTool(name, a) {
  if (name === 'run_shell') return sh(a.cmd);
  if (name === 'write_file') { const f = path.resolve(WORK, a.path); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, String(a.text === undefined ? '' : a.text)); return 'written ' + f; }
  if (name === 'read_file') { try { return fs.readFileSync(path.resolve(WORK, a.path), 'utf8').slice(0, 20000); } catch (e) { return 'error ' + e.message; } }
  if (name === 'http_get') { try { const r = await fetch(a.url, { signal: AbortSignal.timeout(30000) }); return `status ${r.status}\n` + (await r.text()).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 4000); } catch (e) { return 'error ' + e.message; } }
  return 'unknown tool';
}

async function runJob(job) {
  const msgs = [
    { role: 'system', content: 'You are a worker agent on a small Linux box. Do the task with the tools you have (shell, files, http). No browser is available on this worker: if the task needs clicking a site or a login, stop and say so plainly. Anything that needs a human (captcha, phone, verification code) is not yours to do: report it and stop. Verify with a tool before you claim something. Finish with a short factual summary in Roman Hinglish.' },
    { role: 'user', content: String(job.task || '') },
  ];
  let step = 0;
  for (; step < MAX_STEPS; step++) {
    const r = await api('/api/worker/llm', { messages: msgs, tools: TOOLS, role: 'agent' });
    if (!r.message) return { status: 'failed', summary: 'hub llm error: ' + JSON.stringify(r).slice(0, 200), step };
    const m = r.message; msgs.push({ role: 'assistant', content: m.content || '', tool_calls: m.tool_calls });
    if (!m.tool_calls || !m.tool_calls.length) return { status: 'done', summary: String(m.content || '').slice(0, 2000), step };
    for (const tc of m.tool_calls) {
      let a = {}; try { a = JSON.parse(tc.function.arguments || '{}'); } catch {}
      if (tc.function.name === 'finish') { return { status: 'done', summary: String(a.summary || 'done').slice(0, 2000), step }; }
      const out = await runTool(tc.function.name, a);
      msgs.push({ role: 'tool', tool_call_id: tc.id, content: String(out).slice(0, 6000) });
      await api('/api/worker/report', { id: WORKER_ID, jobId: job.id, step: step + 1, last: tc.function.name + ' ' + String(tc.function.arguments || '').slice(0, 60), status: 'running' }).catch(() => {});
    }
  }
  return { status: 'failed', summary: 'step budget used without finishing', step };
}

let WORKER_ID = '';
(async () => {
  const j = await api('/api/worker/join', { label: LABEL, info: { host: os.hostname(), cpu: (os.cpus() || [{}])[0].model || '', mem: Math.round(os.totalmem() / 1e9) + 'GB', node: process.version } });
  if (!j.id) { console.log('worker: join failed', JSON.stringify(j).slice(0, 200)); process.exit(1); }
  WORKER_ID = j.id; console.log('worker joined', WORKER_ID, LABEL);
  setInterval(() => api('/api/worker/next?id=' + WORKER_ID).catch(() => {}), 20000);
  for (;;) {
    let job = null;
    try { job = await api('/api/worker/next?id=' + WORKER_ID); } catch { await new Promise((r) => setTimeout(r, 5000)); continue; }
    if (!job || !job.id) { await new Promise((r) => setTimeout(r, 5000)); continue; }
    console.log('worker got job', job.id);
    let res;
    try { res = await runJob(job); } catch (e) { res = { status: 'failed', summary: 'worker error: ' + e.message, step: 0 }; }
    await api('/api/worker/report', { id: WORKER_ID, jobId: job.id, step: res.step, status: res.status, summary: res.summary }).catch((e) => console.log('report failed', e.message));
    console.log('job', job.id, res.status, String(res.summary || '').slice(0, 120));
  }
})().catch((e) => { console.log('worker fatal', e.message); process.exit(1); });
