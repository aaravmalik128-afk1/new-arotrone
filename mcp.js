// MCP client: talk to an outside MCP server over stdio (the transport every MCP server ships with).
//
// Hermes has `hermes mcp` to add servers and a whole toolset behind it. Arow had nothing, so an outside
// server could not be used at all. This speaks JSON-RPC 2.0 over the server's stdin/stdout: initialize,
// tools/list, tools/call. No package, no daemon: a server is started when a tool on it is used, and the
// process is closed after the call so nothing leaks between turns.
//
// Servers are registered in data/hubmem/mcp.json as {name: {cmd, args, env?, note?}}.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const HUBROOT = () => process.env.HUB_ROOT || '/home/container';
export const registryPath = () => path.join(HUBROOT(), 'data', 'hubmem', 'mcp.json');
const safeName = (n) => String(n || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);

export function loadRegistry() {
  try { const j = JSON.parse(fs.readFileSync(registryPath(), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
export function saveRegistry(reg) {
  const f = registryPath();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(reg, null, 2));
}
export function listServers() {
  const reg = loadRegistry();
  return Object.keys(reg).map((k) => ({ name: k, cmd: reg[k].cmd, args: reg[k].args || [], note: reg[k].note || '' }));
}
export function addServer({ name, cmd, args = [], env = {}, note = '' }) {
  const n = safeName(name);
  if (!n) throw new Error('a server needs a name (a-z, 0-9, - and _)');
  const c = String(cmd || '').trim();
  if (!c) throw new Error('a server needs a command to start it');
  if (!Array.isArray(args)) throw new Error('args must be a list of strings');
  const reg = loadRegistry();
  reg[n] = { cmd: c, args: args.map(String), env: env && typeof env === 'object' ? env : {}, note: String(note || '') };
  saveRegistry(reg);
  return { name: n, cmd: c, args: reg[n].args };
}
export function removeServer(name) {
  const n = safeName(name);
  const reg = loadRegistry();
  if (!reg[n]) return false;
  delete reg[n];
  saveRegistry(reg);
  return true;
}

// One short-lived session against one server.
export class McpSession {
  constructor(server, { timeoutMs = 20000 } = {}) {
    this.server = server;
    this.timeoutMs = timeoutMs;
    this.nextId = 1;
    this.pending = new Map();
    this.buf = '';
    this.stderr = '';
    this.closed = false;
  }
  start() {
    return new Promise((resolve, reject) => {
      try {
        this.proc = spawn(this.server.cmd, this.server.args || [], {
          stdio: ['pipe', 'pipe', 'pipe'],
          env: { ...process.env, ...(this.server.env || {}) },
        });
      } catch (e) { return reject(new Error('could not start "' + this.server.cmd + '": ' + e.message)); }
      // Wait for the 'spawn' event: a bad command reports ENOENT asynchronously, and resolving before
      // that would turn a "no such file" into a 20-second timeout with no reason in it.
      this.proc.once('spawn', () => { this.ready = true; resolve(); });
      this.proc.on('error', (e) => { if (!this.ready) { this.closed = true; reject(new Error('server did not start (' + this.server.cmd + '): ' + e.message)); } });
      this.proc.on('exit', (code) => {
        for (const [, p] of this.pending) p.reject(new Error('server exited (code ' + code + ')' + (this.stderr ? ': ' + this.stderr.slice(0, 200) : '')));
        this.pending.clear();
        if (!this.ready) fail(new Error('server exited before answering (code ' + code + ')' + (this.stderr ? ': ' + this.stderr.slice(0, 200) : '')));
      });
      this.proc.stdout.on('data', (d) => this.onData(d));
      this.proc.stderr.on('data', (d) => { this.stderr = (this.stderr + String(d)).slice(-2000); });
    });
  }
  onData(d) {
    this.buf += String(d);
    let i;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const p = this.pending.get(msg.id);
      if (!p) continue;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error('server error ' + (msg.error.code ?? '') + ': ' + String(msg.error.message || '').slice(0, 300)));
      else p.resolve(msg.result);
    }
  }
  request(method, params = {}) {
    const id = this.nextId++;
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.pending.delete(id); reject(new Error(method + ' timed out after ' + this.timeoutMs + ' ms')); }, this.timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(t); resolve(v); },
        reject: (e) => { clearTimeout(t); reject(e); },
      });
      try { this.proc.stdin.write(body); } catch (e) { clearTimeout(t); this.pending.delete(id); reject(new Error('could not write to the server: ' + e.message)); }
    });
  }
  async initialize() {
    const r = await this.request('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'arow-hub', version: '1.0.0' },
    });
    try { this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'); } catch {}
    return r;
  }
  async tools() {
    const r = await this.request('tools/list', {});
    return Array.isArray(r?.tools) ? r.tools : [];
  }
  async call(tool, args = {}) {
    return this.request('tools/call', { name: String(tool), arguments: args || {} });
  }
  close() {
    this.closed = true;
    try { this.proc?.stdin.end(); } catch {}
    try { this.proc?.kill(); } catch {}
  }
}

// One call, start to finish, with the process always closed.
export async function withServer(name, fn) {
  const reg = loadRegistry();
  const n = safeName(name);
  const s = reg[n];
  if (!s) throw new Error('no MCP server called "' + n + '" (known: ' + (Object.keys(reg).join(', ') || 'none') + ')');
  const sess = new McpSession({ cmd: s.cmd, args: s.args || [], env: s.env || {} });
  try {
    await sess.start();
    const init = await sess.initialize();
    return await fn(sess, init);
  } finally { sess.close(); }
}

// A tool result from MCP is a list of content blocks; flatten it to text the model can read.
export function flattenResult(r) {
  const parts = [];
  for (const c of (r?.content || [])) {
    if (c?.type === 'text') parts.push(String(c.text || ''));
    else if (c?.type === 'image') parts.push('[image ' + (c.mimeType || '') + ', ' + Math.round(String(c.data || '').length * 0.75 / 1024) + ' KB]');
    else if (c?.type === 'resource') parts.push('[resource ' + (c.resource?.uri || '') + ']');
    else parts.push(JSON.stringify(c).slice(0, 300));
  }
  if (r?.isError) return 'server reported an error: ' + (parts.join('\n') || '(no message)');
  return parts.join('\n').slice(0, 6000) || '(the server returned nothing)';
}
