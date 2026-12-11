// One small store for the things the menu commands change and the agent loop has to obey: settings,
// commands held for approval, the steer inbox, the prompt queue, the pause switch, work-dir
// checkpoints and the automation suggestions. Both the agent loop and the menu read the same file, so a
// setting set from Telegram is the setting the next turn actually uses.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const DIR = () => process.env.HUB_DATA || '/home/container/data';
const FILE = () => path.join(DIR(), 'control.json');

const DEFAULTS = () => ({
  paused: false,
  global: {
    footer: true,
    mute: false,
    yolo: false,
    approvals: 'ask', // ask | auto | deny
    fast: false,
    voice: false,
    busy: 'queue', // queue | steer | interrupt
    autoprune: false,
    personality: 'default',
    home: null,
    model: null,
  },
  sessions: {}, // key -> { model, reasoning, goal, title, topic }
  queue: {}, // key -> [prompt]
  held: {}, // id -> { id, key, cmd, at }
  allow: [], // { id, cmd, at } - dangerous commands the owner has said yes to once, exact match only
  suggestions: [], // { at, text }
  checkpoints: [], // { id, at, label, bytes, dir }
});

export function read() {
  let j = {};
  try { j = JSON.parse(fs.readFileSync(FILE(), 'utf8')); } catch {}
  const d = DEFAULTS();
  return { ...d, ...j, global: { ...d.global, ...(j.global || {}) } };
}
export function write(d) {
  try { fs.mkdirSync(DIR(), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(d, null, 1)); } catch {}
}
export const all = () => read();
export const get = (k) => read().global[k];
export function set(k, v) { const d = read(); d.global[k] = v; write(d); return v; }
export const sess = (key) => read().sessions[key] || {};
export function setSess(key, field, value) {
  const d = read();
  d.sessions[key] = { ...(d.sessions[key] || {}) };
  if (value === undefined) delete d.sessions[key][field]; else d.sessions[key][field] = value;
  write(d);
  return value;
}

// The personalities the menu offers. Each is one line added to the system prompt, so /personality
// changes the next turn instead of only printing a label.
export const PERSONALITIES = {
  default: '',
  short: 'Answer in as few words as possible, Roman Hinglish, no preamble, no summary line.',
  teacher: 'Explain as you go: one line of what you are doing and why, then the result. Roman Hinglish, plain words.',
  hacker: 'Be terse and technical. Skip reassurance. State facts, commands and results only.',
};

export const isPaused = () => read().paused;
export function setPaused(v) { const d = read(); d.paused = !!v; write(d); return d.paused; }

// A dangerous command waits here instead of being refused, so /approve and /deny have something real
// to act on. The id is short and unguessable enough that a stale /approve cannot pick up a new command.
export function hold(key, cmd) {
  const d = read();
  const id = crypto.randomBytes(3).toString('hex');
  d.held[id] = { id, key: String(key || ''), cmd: String(cmd).slice(0, 500), at: new Date().toISOString() };
  // keep the store small: only the last 20 held commands survive
  const ids = Object.keys(d.held);
  for (const old of ids.slice(0, Math.max(0, ids.length - 20))) delete d.held[old];
  write(d);
  return d.held[id];
}
// The allowlist: a dangerous command the owner approved once can be allowed by its exact text, so the
// same job does not stop him every time. Exact match only - a near-miss still asks - and the hard blocks
// below are never allowed, because those are not a judgement call.
const NEVER_ALLOW = /(rm\s+-rf\s+\/(\s|$)|mkfs|dd\s+if=|shutdown|reboot|:\(\)\{|>\s*\/dev\/sd)/;
export const allowAdd = (cmd) => {
  const c = String(cmd || '').trim();
  if (!c) return { error: 'command required' };
  if (NEVER_ALLOW.test(c)) return { error: 'this one is never allowed: ' + c.slice(0, 80) };
  const d = read();
  if ((d.allow || []).some((a) => a.cmd === c)) return { error: 'already allowed' };
  const rec = { id: crypto.randomBytes(3).toString('hex'), cmd: c.slice(0, 500), at: new Date().toISOString() };
  d.allow = [...(d.allow || []), rec].slice(-50);
  write(d);
  return { item: rec };
};
export const allowList = () => read().allow || [];
export const allowRemove = (id) => {
  const d = read(); const before = (d.allow || []).length;
  d.allow = (d.allow || []).filter((a) => a.id !== String(id));
  write(d);
  return { removed: before - d.allow.length };
};
export const isAllowed = (cmd) => {
  const c = String(cmd || '').trim();
  if (!c || NEVER_ALLOW.test(c)) return false;
  return (read().allow || []).some((a) => a.cmd === c);
};
export function heldList() { return Object.values(read().held).sort((a, b) => a.at.localeCompare(b.at)); }
export function takeHeld(id) {
  const d = read();
  const rec = d.held[String(id || '').replace('#', '')];
  if (!rec) return null;
  delete d.held[rec.id];
  write(d);
  return rec;
}

export function steer(key, text) {
  const d = read();
  d.sessions[key] = { ...(d.sessions[key] || {}) };
  const box = d.sessions[key].steer || [];
  box.push(String(text).slice(0, 1000));
  d.sessions[key].steer = box.slice(-5);
  write(d);
  return box.length;
}
export function takeSteer(key) {
  const d = read();
  const box = d.sessions[key]?.steer || [];
  if (!box.length) return '';
  d.sessions[key].steer = [];
  write(d);
  return box.join(' / ');
}

export function enqueue(key, text) {
  const d = read();
  d.queue[key] = [...(d.queue[key] || []), String(text).slice(0, 2000)];
  write(d);
  return d.queue[key].length;
}
export function dequeue(key) {
  const d = read();
  const list = d.queue[key] || [];
  if (!list.length) return '';
  const first = list.shift();
  d.queue[key] = list;
  write(d);
  return first;
}
export const queueList = (key) => read().queue[key] || [];

export const setGoal = (key, text) => setSess(key, 'goal', String(text || '').slice(0, 600));
export const goalFor = (key) => sess(key).goal || '';
export const clearGoal = (key) => setSess(key, 'goal', undefined);
export const setTitle = (key, t) => setSess(key, 'title', String(t || '').slice(0, 80));
export const titleFor = (key) => sess(key).title || '';

export function addSuggestion(text) {
  const d = read();
  d.suggestions = [{ at: new Date().toISOString(), text: String(text).slice(0, 500) }, ...(d.suggestions || [])].slice(0, 50);
  write(d);
  return d.suggestions.length;
}
export const listSuggestions = () => read().suggestions || [];
export function clearSuggestions() { const d = read(); d.suggestions = []; write(d); }

// ---- work-dir checkpoints, so /rollback has something real to go back to ----
const SKIP = new Set(['node_modules', '.git', 'pw', 'keys']);
function treeSize(dir, cap = 20 * 1024 * 1024) {
  let total = 0;
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (SKIP.has(e.name)) continue;
      const p = path.join(d, e.name);
      try {
        if (e.isDirectory()) walk(p);
        else total += fs.statSync(p).size;
      } catch {}
      if (total > cap) return;
    }
  };
  walk(dir);
  return total;
}
export function checkpoint(root, label = 'turn') {
  if (!root || !fs.existsSync(root)) return { error: 'no work dir to snapshot' };
  const bytes = treeSize(root);
  if (bytes > 20 * 1024 * 1024) return { error: 'the work dir is ' + Math.round(bytes / 1048576) + ' MB, too big to snapshot (20 MB cap)' };
  const d = read();
  const id = crypto.randomBytes(3).toString('hex');
  const dir = path.join(DIR(), 'checkpoints', id);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.cpSync(root, dir, { recursive: true, filter: (src) => !SKIP.has(path.basename(src)) });
  } catch (e) { return { error: 'could not snapshot: ' + e.message.slice(0, 100) }; }
  d.checkpoints = [{ id, at: new Date().toISOString(), label, bytes, dir }, ...(d.checkpoints || [])].slice(0, 5);
  const keep = new Set(d.checkpoints.map((c) => c.dir));
  for (const c of read().checkpoints || []) if (!keep.has(c.dir)) { try { fs.rmSync(c.dir, { recursive: true, force: true }); } catch {} }
  write(d);
  return { id, bytes, at: d.checkpoints[0].at };
}
export const listCheckpoints = () => read().checkpoints || [];
export function restoreCheckpoint(id, root) {
  const c = listCheckpoints().find((x) => x.id === String(id || '').replace('#', ''));
  if (!c) return { error: 'no checkpoint ' + id + '. /rollback with no id lists them.' };
  if (!fs.existsSync(c.dir)) return { error: 'that checkpoint is gone from disk' };
  try {
    // restore in place: files that were deleted come back, files that changed go back to the snapshot
    fs.cpSync(c.dir, root, { recursive: true, force: true });
    return { ok: true, at: c.at, label: c.label };
  } catch (e) { return { error: 'restore failed: ' + e.message.slice(0, 120) }; }
}

// ---- saved conversations, so /title, /save and /resume mean something ----
export function saveTranscript(key, title, messages) {
  const d = read();
  const name = String(title || d.sessions[key]?.title || key).replace(/[^a-zA-Z0-9 _-]/g, '').trim().slice(0, 60) || key;
  d.sessions[key] = { ...(d.sessions[key] || {}), title: name };
  d.transcripts = { ...(d.transcripts || {}), [name]: { key, at: new Date().toISOString(), messages: (messages || []).filter((m) => m.role !== 'system').slice(-200) } };
  write(d);
  return name;
}
export function listTranscripts() {
  return Object.entries(read().transcripts || {}).map(([name, t]) => ({ name, at: t.at, turns: Math.floor((t.messages || []).length / 2) })).sort((a, b) => b.at.localeCompare(a.at));
}
export function loadTranscript(name) {
  const t = (read().transcripts || {})[String(name || '').trim()];
  return t ? { name: String(name).trim(), messages: t.messages || [], at: t.at } : null;
}
export function pruneTranscripts(days = 30) {
  const d = read();
  const cut = Date.now() - days * 86400000;
  let n = 0;
  for (const [name, t] of Object.entries(d.transcripts || {})) {
    if (Date.parse(t.at) < cut) { delete d.transcripts[name]; n++; }
  }
  write(d);
  return n;
}
