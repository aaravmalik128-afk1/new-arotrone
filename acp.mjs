#!/usr/bin/env node
// ACP (Agent Client Protocol) server: Arow as an agent an editor can drive.
// An ACP client speaks JSON-RPC over stdin/stdout, one message per line. Editors that speak ACP
// (Zed, and the other clients that adopted it) start this file and then call session/new and
// session/prompt; every prompt runs a real agent turn here, with the same tools as the chat.
import path from 'node:path';
import fs from 'node:fs';

const base = path.resolve(process.cwd(), '..');
const keydir = path.join(base, 'keys');
globalThis.__HUBKEYS = {};
try { for (const f of fs.readdirSync(keydir)) globalThis.__HUBKEYS[f] = fs.readFileSync(path.join(keydir, f), 'utf8').trim(); } catch {}
try { const extra = path.join(base, 'data', 'keys'); if (fs.existsSync(extra)) for (const f of fs.readdirSync(extra)) { try { const v = fs.readFileSync(path.join(extra, f), 'utf8').trim(); if (v) globalThis.__HUBKEYS[f] = v; } catch {} } } catch {}
process.env.HUB_WORK = process.env.HUB_WORK || path.join(base, 'work');
process.env.HUB_DATA = process.env.HUB_DATA || path.join(base, 'data');
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
fs.mkdirSync(process.env.HUB_DATA, { recursive: true });

// stdout belongs to the protocol: one JSON-RPC message per line, nothing else. The hub's modules
// log as they load ("tools ready: 197 ..."), and a log line on stdout breaks every ACP client, so
// the real writer is captured here and everything else is pushed to stderr.
const OUT = process.stdout.write.bind(process.stdout);
process.stdout.write = () => true;
const send = (o) => OUT(JSON.stringify(o) + '\n');
for (const k of ['log', 'info', 'debug', 'warn']) { const orig = console[k].bind(console); console[k] = (...a) => { try { process.stderr.write('[log] ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ') + '\n'); } catch { orig(...a); } }; }
const sessions = new Map();
const log = (...a) => { try { process.stderr.write('[acp] ' + a.join(' ') + '\n'); } catch {} };

let agent = null;
const getAgent = async () => (agent ||= await import('./agent.js'));

async function handle(msg) {
  const { id, method, params } = msg || {};
  const reply = (result) => send({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });
  if (method === 'initialize') {
    return reply({ protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: false, audio: false, embeddedContext: false }, loadSession: false }, authMethods: [] });
  }
  if (method === 'session/new') {
    const sid = 'acp-' + Math.random().toString(36).slice(2, 10);
    sessions.set(sid, { cwd: String(params?.cwd || process.env.HUB_WORK) });
    return reply({ sessionId: sid });
  }
  if (method === 'session/load') return reply({});
  if (method === 'session/cancel') { const s = sessions.get(String(params?.sessionId || '')); if (s?.ac) s.ac.abort(); return; }
  if (method === 'session/prompt') {
    const sid = String(params?.sessionId || '');
    const s = sessions.get(sid);
    if (!s) return fail(-32001, 'unknown session: ' + sid);
    const text = (params?.prompt || []).filter((p) => p && (p.type === 'text' || p.kind === 'text')).map((p) => String(p.text || '')).join('\n').trim();
    if (!text) return fail(-32602, 'empty prompt');
    try {
      s.ac = new AbortController();
      // A running hub keeps its provider keys in memory only (the boot deletes them from disk), so an
      // ACP server started as a separate process can point at the live hub instead of holding its own
      // keys: HUB_ACP_URL plus HUB_ACP_TOKEN makes every prompt a real turn on the hub over its A2A
      // endpoint. Without them it runs the turn in this process with whatever keys it can load.
      let out = '';
      if (process.env.HUB_ACP_URL) {
        const url = String(process.env.HUB_ACP_URL).replace(/\/+$/, '') + '/api/a2a';
        const tok = process.env.HUB_ACP_TOKEN || (await import('./a2a.js')).token('a2a');
        const resp = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + tok }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'message/send', params: { message: { role: 'user', parts: [{ kind: 'text', text }] }, metadata: { peer: 'acp' } } }), signal: s.ac.signal });
        const j = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error('hub said ' + resp.status);
        if (j.error) throw new Error(j.error.message || 'hub error');
        out = String(j.result?.artifacts?.[0]?.parts?.[0]?.text || '').trim();
      } else {
        const ag = await getAgent();
        const sess = ag.sessionFor(sid, { role: 'user' });
        const r = await ag.converse(sess, text, { origin: 'acp', signal: s.ac.signal });
        out = String(r?.reply || '').trim();
      }
      if (out) send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: out } } } });
      return reply({ stopReason: s.ac.signal.aborted ? 'cancelled' : 'end_turn' });
    } catch (e) {
      return fail(-32603, String(e.message || e).slice(0, 300));
    }
  }
  if (id === undefined || id === null) return; // a notification we do not handle: no reply owed
  return fail(-32601, 'method not found: ' + String(method));
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', async (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
    if (!line) continue;
    let msg; try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse error' } }); continue; }
    handle(msg).catch((e) => log('handler failed: ' + String(e.message || e)));
  }
});
process.stdin.on('end', () => { log('stdin closed, exiting'); setTimeout(() => process.exit(0), 200); });
