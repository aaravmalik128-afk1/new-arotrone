// Users of Arow: one private record per user (registry + their own memory file). Admin-only tools read this.
import fs from 'node:fs'; import path from 'node:path'; import { touchState } from './state.js';
const DATA = () => process.env.HUB_DATA || '/home/container/data';
const UDIR = () => path.join(DATA(), 'users');
const IDX = () => path.join(UDIR(), 'index.json');
const safeId = (id) => String(id || '').replace(/[^0-9A-Za-z_-]/g, '').slice(0, 40) || 'unknown';
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o)); touchState(); } catch (e) { console.log('user store err', String(e.message).slice(0, 80)); } };

export const index = () => readJson(IDX(), {});

// The welcome line every new user gets, exactly as the founder wrote it.
export const WELCOME_USER = 'Main Arow hoon, mujhe Aarav Malik ne banaya hai, main ek multi tasking AI assistant. Kuch bhi pucho ya kaam bolo: sawal, padhai, page padhna, document, photo, voice. Seedha likho.';
export const needsWelcome = (id) => { const u = index()[safeId(id)]; return !u || !u.welcomed; };
export const markWelcomed = (id) => touchUser(id, { welcomed: true });
export function touchUser(id, info = {}) {
  const k = safeId(id); const all = index();
  const u = all[k] || { id: k, first: new Date().toISOString(), msgs: 0 };
  if (info.name) u.name = String(info.name).slice(0, 60);
  if (info.username) u.username = String(info.username).slice(0, 40);
  if (info.role) u.role = info.role;
  if (info.welcomed) u.welcomed = true;
  u.last = new Date().toISOString();
  if (info.bump) u.msgs = (u.msgs || 0) + 1;
  all[k] = u; writeJson(IDX(), all);
  return u;
}
export function listUsers() {
  const all = index(); let changed = false;
  try {
    for (const f of fs.readdirSync(UDIR())) {
      if (!f.endsWith('.json') || f === 'index.json') continue;
      const id = f.replace(/\.json$/, ''); if (all[id]) continue;
      const m = readJson(path.join(UDIR(), f), {});
      all[id] = { id, role: 'user', msgs: 0, first: m.saved || '', last: m.saved || '' }; changed = true;
    }
  } catch {}
  if (changed) writeJson(IDX(), all);
  return Object.values(all).sort((a, b) => String(b.last).localeCompare(String(a.last)));
}
export const userCount = () => listUsers().length;
const memFile = (id) => path.join(UDIR(), safeId(id) + '.json');
export const loadUserMem = (id) => readJson(memFile(id), { facts: [], profile: [], history: [], timers: [] });
export function saveUserMem(session) {
  const data = { facts: session.facts || [], profile: session.profile || [], history: (session.messages || []).slice(1).filter((m) => (m.role === 'user' || m.role === 'assistant') && !m.tool_calls && m.content).slice(-40).map((m) => ({ role: m.role, content: String(m.content).slice(0, 1500) })), timers: (session.timers || []).map(({ id, at, text }) => ({ id, at, text })), saved: new Date().toISOString() };
  writeJson(memFile(session.key), data);
  return data;
}
export function userDetail(id) {
  const k = safeId(id); const all = index(); const u = all[k];
  if (!u) return 'no such user';
  const m = loadUserMem(k);
  const last = (m.history || []).slice(-6).map((x) => `${x.role === 'user' ? 'user' : 'arow'}: ${String(x.content).replace(/\s+/g, ' ').slice(0, 120)}`);
  return `user ${u.name || '?'}${u.username ? ' (@' + u.username + ')' : ''} | id ${k} | role ${u.role || 'user'}\nmessages: ${u.msgs || 0} | first ${String(u.first).slice(0, 16)} | last ${String(u.last).slice(0, 16)}\nsaved notes (${(m.facts || []).length}): ${(m.facts || []).join('; ') || 'none'}\nlast messages:\n${last.join('\n') || '(none)'}`;
}
const T = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
export const TOOLS_USERS = [
  T('users_list', 'Admin only: list everyone who has used Arow with name, username, id, message count and last seen.'),
  T('user_detail', 'Admin only: one user\'s details (name, id, message count, first/last seen, their saved notes, last few messages).', { id: { type: 'string' } }, ['id']),
];
export const USER_TOOL_NAMES = new Set(TOOLS_USERS.map((t) => t.function.name));
export function toolUsers(name, a = {}) {
  if (name === 'users_list') { const L = listUsers(); return L.length ? `${L.length} users:\n` + L.map((u) => `- ${u.name || '?'}${u.username ? ' @' + u.username : ''} | id ${u.id} | ${u.role || 'user'} | msgs ${u.msgs || 0} | last ${String(u.last).slice(0, 16)}`).join('\n') : 'no users yet'; }
  if (name === 'user_detail') return userDetail(a.id);
  return 'unknown tool';
}
