// A small LSP client: start a language server over stdio, initialize, open one file, wait for its
// diagnostics, then shut it down. Used on the alwaysdata host, which is where a real server lives.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const [, , serverCmd, fileArg] = process.argv;
const file = path.resolve(fileArg || 'probe.py');
const uri = 'file://' + file;

const proc = spawn(serverCmd, [], { shell: true, stdio: ['pipe', 'pipe', 'pipe'] });
let id = 0;
const pending = new Map();
const diagnostics = new Map();
const seen = [];
let buf = Buffer.alloc(0);

proc.stdout.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  for (;;) {
    const sep = buf.indexOf('\r\n\r\n');
    if (sep < 0) return;
    const head = buf.slice(0, sep).toString();
    const m = /Content-Length: (\d+)/i.exec(head);
    if (!m) { buf = buf.slice(sep + 4); continue; }
    const len = Number(m[1]);
    if (buf.length < sep + 4 + len) return;
    const body = buf.slice(sep + 4, sep + 4 + len).toString();
    buf = buf.slice(sep + 4 + len);
    let msg; try { msg = JSON.parse(body); } catch { continue; }
    if (msg.method) seen.push(msg.method);
    if (msg.id !== undefined && pending.has(msg.id)) { const r = pending.get(msg.id); pending.delete(msg.id); r(msg); }
    else if (msg.method === 'textDocument/publishDiagnostics') diagnostics.set(msg.params.uri, msg.params.diagnostics || []);
  }
});

const send = (o) => { const s = JSON.stringify(o); proc.stdin.write('Content-Length: ' + Buffer.byteLength(s) + '\r\n\r\n' + s); };
const request = (method, params, ms = 20000) => new Promise((res, rej) => {
  const myId = ++id; pending.set(myId, res); send({ jsonrpc: '2.0', id: myId, method, params });
  setTimeout(() => { if (pending.has(myId)) { pending.delete(myId); rej(new Error('timeout on ' + method)); } }, ms);
});
const notify = (method, params) => send({ jsonrpc: '2.0', method, params });

const text = fs.readFileSync(file, 'utf8');
const init = await request('initialize', { processId: process.pid, rootUri: 'file://' + path.dirname(file), capabilities: { textDocument: { publishDiagnostics: {} } }, workspaceFolders: null });
notify('initialized', {});
notify('textDocument/didOpen', { textDocument: { uri, languageId: 'python', version: 1, text } });
const t0 = Date.now();
let diags = [];
while (Date.now() - t0 < 20000) {
  if (diagnostics.has(uri)) { diags = diagnostics.get(uri); break; }
  await new Promise((r) => setTimeout(r, 200));
}
const out = {
  server: String(init?.result?.serverInfo?.name || serverCmd) + ' ' + String(init?.result?.serverInfo?.version || ''),
  capabilities: Object.keys(init?.result?.capabilities || {}).slice(0, 8),
  file,
  seen: [...new Set(seen)],
  diagnostics: diags.map((d) => ({ line: (d.range?.start?.line ?? 0) + 1, severity: d.severity, message: String(d.message || '').slice(0, 200), source: d.source || '' })),
};
try { await request('shutdown', null, 3000); notify('exit', null); } catch {}
console.log(JSON.stringify(out, null, 1));
proc.kill();
process.exit(0);
