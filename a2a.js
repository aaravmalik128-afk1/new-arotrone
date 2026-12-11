// Agent-to-agent surface: an A2A (Agent2Agent) endpoint another agent can call, and peer DMs
// between two Arotron hubs. Both run a real turn on the receiving side; neither is a canned reply.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';

// One token per job, kept in data/ so it survives a deploy. Same shape as the GPU worker token.
export function token(kind = 'a2a') {
  const f = path.join(DATA(), kind + 'token');
  try { const v = fs.readFileSync(f, 'utf8').trim(); if (v) return v; } catch {}
  const t = crypto.randomBytes(24).toString('hex');
  try { fs.mkdirSync(DATA(), { recursive: true }); fs.writeFileSync(f, t, { mode: 0o600 }); } catch {}
  return t;
}

export const authOk = (req, kind = 'a2a') => {
  const want = token(kind);
  const got = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!want || !got || got.length !== want.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want)); } catch { return false; }
};

// The public Agent Card: what this agent is, where to call it, and what it can do. No secrets in it.
export function agentCard(base) {
  const b = String(base || '').replace(/\/+$/, '');
  return {
    protocolVersion: '0.2.5',
    name: 'Arow',
    description: 'Aarav Malik ka personal AI hub: web research, his own Linux box, GPU jobs on a Colab T4, media, files and skills.',
    url: b + '/api/a2a',
    preferredTransport: 'JSONRPC',
    version: '1.0.0',
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: true },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain'],
    skills: [
      { id: 'chat', name: 'Conversation', description: 'Answer a question or do a task in a real agent turn with tools.', tags: ['general'], examples: ['What is the price of the Pixel 8a today?'] },
      { id: 'research', name: 'Web research', description: 'Search the web and read pages, then answer with the sources.', tags: ['web', 'research'], examples: ['Compare two laptops under 60000 rupees'] },
      { id: 'box', name: 'His Linux box', description: 'Run shell commands and code on the hub machine.', tags: ['shell', 'code'], examples: ['List the files in the work dir'] },
      { id: 'gpu', name: 'GPU jobs', description: 'Enqueue a Python job for a free Colab T4 worker.', tags: ['gpu', 'python'], examples: ['Train this small model on the GPU'] },
    ],
  };
}

const TASKS = new Map();
const tasksFile = () => path.join(DATA(), 'a2atasks.json');
export function loadTasks() {
  if (TASKS.size) return;
  try { const j = JSON.parse(fs.readFileSync(tasksFile(), 'utf8')); for (const t of j.tasks || []) TASKS.set(t.id, t); } catch {}
}
const saveTasks = () => { try { fs.writeFileSync(tasksFile(), JSON.stringify({ tasks: [...TASKS.values()].slice(-50) })); } catch {} };

const textOf = (message) => (message?.parts || []).filter((p) => p && (p.kind === 'text' || p.type === 'text')).map((p) => String(p.text || '')).join('\n').trim();

// One A2A call: a real turn, in its own session, as a guest (never the owner's session).
export async function handleA2A(reqBody, { origin = 'a2a' } = {}) {
  loadTasks();
  const rpc = reqBody || {};
  const id = rpc.id ?? null;
  const method = String(rpc.method || '');
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'tasks/get' || method === 'tasks/cancel') {
    const t = TASKS.get(String(rpc.params?.id || ''));
    if (!t) return fail(-32001, 'no such task');
    if (method === 'tasks/cancel' && t.status?.state === 'completed') return fail(-32002, 'task already completed');
    return reply(t);
  }
  if (method !== 'message/send' && method !== 'message/stream') return fail(-32601, 'method not found: ' + method);
  const text = textOf(rpc.params?.message);
  if (!text) return fail(-32602, 'no text part in params.message');
  const peer = String(rpc.params?.metadata?.peer || origin).replace(/[^0-9A-Za-z_.-]/g, '').slice(0, 40) || 'a2a';
  const taskId = 'task-' + crypto.randomBytes(8).toString('hex');
  const ctx = String(rpc.params?.contextId || rpc.params?.message?.contextId || 'ctx-' + crypto.randomBytes(6).toString('hex'));
  const task = { id: taskId, contextId: ctx, kind: 'task', status: { state: 'working', timestamp: new Date().toISOString() }, metadata: { peer } };
  TASKS.set(taskId, task); saveTasks();
  const t0 = Date.now();
  try {
    const ag = await import('./agent.js');
    const s = ag.sessionFor('a2a-' + peer, { role: 'user' });
    const r = await ag.converse(s, text, { origin: 'a2a:' + peer });
    const out = String(r?.reply || '').trim() || '(no reply)';
    Object.assign(task, {
      status: { state: 'completed', timestamp: new Date().toISOString() },
      artifacts: [{ artifactId: 'art-' + crypto.randomBytes(6).toString('hex'), name: 'reply', parts: [{ kind: 'text', text: out }] }],
      metadata: { peer, ms: Date.now() - t0, steps: r?.steps || 0 },
    });
  } catch (e) {
    task.status = { state: 'failed', timestamp: new Date().toISOString(), message: { role: 'agent', parts: [{ kind: 'text', text: String(e.message || e).slice(0, 300) }] } };
  }
  saveTasks();
  return reply(task);
}

// Peer DM: this hub sends a message to another Arotron and gets the other side's real reply back.
export async function sendPeer({ url, token: tok, text, from = 'arow', timeoutMs = 180000 }) {
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw new Error('peer url must be http(s)');
  const target = /\/api\/peer\/?$/.test(u) ? u : u.replace(/\/+$/, '') + '/api/peer';
  const r = await fetch(target, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(tok ? { authorization: 'Bearer ' + tok } : {}) },
    body: JSON.stringify({ from, text }),
    signal: AbortSignal.timeout(Math.min(Number(timeoutMs) || 180000, 300000)),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('peer said ' + r.status + ': ' + String(j.error || '').slice(0, 200));
  return { reply: String(j.reply || ''), session: String(j.session || ''), ms: j.ms || 0 };
}

// The receiving end of a peer DM: a real turn in a session named after the peer.
export async function receivePeer({ from, text }) {
  const who = String(from || 'peer').replace(/[^0-9A-Za-z_.-]/g, '').slice(0, 40) || 'peer';
  const t = String(text || '').trim();
  if (!t) return { error: 'no text' };
  const t0 = Date.now();
  const ag = await import('./agent.js');
  const s = ag.sessionFor('peer-' + who, { role: 'user' });
  const r = await ag.converse(s, t, { origin: 'peer:' + who });
  return { reply: String(r?.reply || ''), session: 'peer-' + who, ms: Date.now() - t0 };
}
