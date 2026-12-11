// Bounded memory: two small stores that survive restarts, plus the quiet review that keeps them.
// Contract adapted from an MIT-licensed agent design; the copyright and permission text of that
// project is kept in THIRD-PARTY-NOTICES.md, which ships with this file.
//
// notes   - who he is, what is going on, what Arow learned about the setup. Hard cap 2200 chars.
// profile - how he wants things done: language, length, tone, standing likes and dislikes. 1375 chars.
//
// Both are rendered into the system prompt ONCE, when the session starts (freeze), so a save made
// mid-conversation does not rewrite the instructions the model is working under. Writes land on
// disk immediately; the tool result shows the live state so the model can see what it has.
import fs from 'node:fs';

export const NOTES_CAP = Number(process.env.HUB_MEM_CAP || 2200);
export const PROFILE_CAP = Number(process.env.HUB_PROFILE_CAP || 1375);
export const MEMORY_REVIEW_TURNS = Number(process.env.HUB_MEM_REVIEW || 5);
const SECRET_RE = /(ghp_[A-Za-z0-9]{10,}|github_pat_|gsk_[A-Za-z0-9]{10,}|nvapi-|sk-or-v1-|AIza[0-9A-Za-z_-]{20,}|\b\d{8,10}:[A-Za-z0-9_-]{30,}|password\s*[:=]\s*\S|api[_-]?key\s*[:=]\s*\S)/i;

const entries = (session, target) => (target === 'profile' ? (session.profile ||= []) : (session.facts ||= []));
const capFor = (target) => (target === 'profile' ? PROFILE_CAP : NOTES_CAP);
const used = (list) => list.reduce((n, e) => n + String(e).length, 0) + Math.max(0, list.length - 1) * 3; // 3 = the " § " separator

export function usageOf(session, target) {
  const list = entries(session, target); const cap = capFor(target);
  return { used: used(list), cap, pct: Math.round((used(list) / cap) * 100), count: list.length };
}

// The block that goes into the system prompt. Frozen at session start.
export function renderBlock(session) {
  const parts = [];
  for (const [target, title] of [['notes', 'MEMORY (your notes)'], ['profile', 'USER PROFILE']]) {
    const list = entries(session, target); const u = usageOf(session, target);
    if (!list.length) continue;
    parts.push(`══════════════════════════════════════════════\n${title} [${u.pct}% - ${u.used}/${u.cap} chars]\n══════════════════════════════════════════════\n${list.join('\n§\n')}`);
  }
  return parts.length ? '\n\n' + parts.join('\n\n') : '';
}

export const freeze = (session) => { session.memBlock = renderBlock(session); return session.memBlock; };

// ---- writes ----
const tooBig = (session, target, list) => {
  const u = usageOf(session, target);
  return `error: that would be ${used(list)} chars and the ${target} store holds ${capFor(target)}. Make room in this same turn: patch an entry to be shorter, or remove one that no longer matters, then retry.`;
};

export function add(session, target, content) {
  const text = String(content || '').replace(/\s+/g, ' ').trim().slice(0, 400);
  if (!text) return 'error: content is required';
  if (SECRET_RE.test(text)) return 'error: refused, that looks like a secret. Never store keys, passwords or tokens.';
  const list = entries(session, target);
  if (list.some((e) => e.toLowerCase() === text.toLowerCase())) return `already saved (${target}, ${usageOf(session, target).pct}% full)`;
  const next = [...list, text];
  if (used(next) > capFor(target)) return tooBig(session, target, next);
  entries(session, target).push(text);
  return `saved to ${target} (${usageOf(session, target).pct}% full, ${usageOf(session, target).count} entries). It is in your instructions from the next session on.`;
}

export function patch(session, target, oldText, content) {
  const o = String(oldText || ''); const nw = String(content || '');
  if (!o) return 'error: old_text is required (the span inside an entry to replace)';
  if (SECRET_RE.test(nw)) return 'error: refused, that looks like a secret.';
  const list = entries(session, target);
  const i = list.findIndex((e) => e.includes(o));
  if (i < 0) return `error: no ${target} entry contains that text. Read the block in your instructions and copy the exact span.`;
  const next = [...list]; next[i] = next[i].replace(o, nw);
  if (used(next) > capFor(target)) return tooBig(session, target, next);
  list[i] = next[i];
  return `patched ${target} (${usageOf(session, target).pct}% full).`;
}

export function remove(session, target, match) {
  const m = String(match || '').toLowerCase().trim();
  if (!m) return 'error: match is required (words from the entry)';
  const list = entries(session, target);
  const keep = list.filter((e) => !e.toLowerCase().includes(m));
  if (keep.length === list.length) return `error: no ${target} entry contains "${m}"`;
  const gone = list.length - keep.length;
  if (target === 'profile') session.profile = keep; else session.facts = keep;
  return `removed ${gone} entry from ${target} (${usageOf(session, target).pct}% full).`;
}

export function memoryTool(args = {}, session) {
  if (!session) return 'error: no session';
  const target = args.target === 'profile' ? 'profile' : 'notes';
  if (Array.isArray(args.operations) && args.operations.length) {
    const out = [];
    for (const op of args.operations.slice(0, 12)) {
      const t = op.target && op.target !== target ? null : target;
      if (!t) { out.push('error: every operation in a batch uses the one top-level target'); continue; }
      out.push(runOne(String(op.action || ''), op, t, session));
    }
    return out.join('\n');
  }
  return runOne(String(args.action || ''), args, target, session);
}

function runOne(action, a, target, session) {
  if (action === 'add') return add(session, target, a.content);
  if (action === 'patch') return patch(session, target, a.old_text, a.content);
  if (action === 'remove') return remove(session, target, a.match || a.old_text);
  if (action === 'list') return renderBlock(session).trim() || 'memory is empty';
  if (action === 'search') return searchMemory(session, a.query);
  return 'error: action must be add, patch, remove, list or search';
}

// ---- cross-session recall: the saved conversation history, not a guess ----
export function searchMemory(session, query) {
  const q = String(query || '').toLowerCase().trim();
  if (q.length < 3) return 'error: give at least 3 characters to search for';
  const words = q.split(/\s+/).filter((w) => w.length > 2);
  const hits = [];
  const seen = new Set();
  for (const [i, m] of (session.messages || []).entries()) {
    if (m.role !== 'user' && m.role !== 'assistant') continue;
    const text = String(m.content || ''); if (!text || seen.has(text)) continue;
    const low = text.toLowerCase();
    if (!low.includes(q) && !words.every((w) => low.includes(w))) continue;
    seen.add(text); hits.push(`${m.role === 'user' ? 'HE' : 'AROW'}${i ? '' : ' (first)'}: ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
  }
  return hits.length ? `${hits.length} match(es) in saved history:\n` + hits.slice(-8).join('\n') : 'nothing in the saved history matches that';
}

export const TOOLS_MEMORY = [
  { type: 'function', function: { name: 'memory', description: 'Your bounded long-term memory, kept across restarts. target=notes (who he is, what is going on, what you learned about the setup) or target=profile (how he wants things done: language, length, tone, standing likes and dislikes). action=add (content), patch (old_text is the span to replace, content the replacement), remove (match = words from the entry), list, search (query). Both stores have a hard character cap: when a write would overflow you get an error and must shorten or drop an entry in the same turn. Never store secrets.', parameters: { type: 'object', properties: { target: { type: 'string', description: 'notes or profile' }, action: { type: 'string' }, content: { type: 'string' }, old_text: { type: 'string' }, match: { type: 'string' }, query: { type: 'string' }, operations: { type: 'array', items: { type: 'object' }, description: 'batch: [{action, content, old_text, match}]' } }, required: ['target'] } } },
];
export const MEMORY_TOOL_NAMES = new Set(['memory']);

// ---- the quiet review: keeps the stores honest instead of letting them rot ----
export const REVIEW_PROMPT = `You are reviewing a finished conversation to keep Arow's memory accurate. The chat is over; nobody is waiting.

Two stores, both small and both capped:
- notes: who he is, what he is working on right now, what is true about his setup and his accounts, and what you learned that a future session would otherwise have to rediscover.
- profile: how he wants things done - language and script, reply length, tone, format, and standing likes or dislikes he stated.

Rules:
- Save only what he said or what a tool result showed. Never infer his traits, skill level, mood or preferences from the topic, the tone or the tools used.
- Never turn a one-off request into a standing preference. "Make this shorter" is not "he likes short answers". Only "always", "from now on", "remember", or a stated standing like or dislike ("I hate markdown") belongs in profile.
- One fact per entry, one short plain sentence. No secrets, no keys, no passwords, no codes.
- Patch or remove an entry that is now wrong or stale instead of adding a second one that contradicts it.
- If a fact would be better as a procedure, leave it out: skills hold procedures, memory holds facts.
- The stores have hard caps. If a store is nearly full, consolidate: merge duplicates, shorten, drop what no longer matters.

When nothing needs saving or fixing, answer exactly: NOTHING TO SAVE`;

export async function runMemoryReview({ session, chatFn, log = () => {} } = {}) {
  if (!session || typeof chatFn !== 'function') return { skipped: true };
  const before = { notes: usageOf(session, 'notes'), profile: usageOf(session, 'profile') };
  const keep = [];
  for (const m of (session.messages || []).slice(-14)) {
    if (m.role === 'user' || m.role === 'assistant') { if (typeof m.content === 'string' && m.content.trim()) keep.push((m.role === 'user' ? 'HE: ' : 'AROW: ') + m.content.slice(0, 500)); }
  }
  const messages = [
    { role: 'system', content: REVIEW_PROMPT + '\n\nCurrent stores:\n' + (renderBlock(session).trim() || '(both empty)') },
    { role: 'user', content: 'The conversation:\n\n' + keep.join('\n') + '\n\nUpdate memory, or answer NOTHING TO SAVE.' },
  ];
  const changed = [];
  for (let step = 0; step < 3; step++) {
    let r;
    try { r = await chatFn(messages, { tools: TOOLS_MEMORY, role: 'agent', timeoutMs: 25000 }); } catch (e) { return { error: String(e.message).slice(0, 120), changed }; }
    const msg = r?.message || {};
    messages.push({ role: 'assistant', content: msg.content ?? '', tool_calls: msg.tool_calls?.length ? msg.tool_calls : undefined });
    if (!msg.tool_calls?.length) break;
    for (const tc of msg.tool_calls) {
      let a = {}; try { a = JSON.parse(tc.function.arguments || '{}'); } catch {}
      const out = tc.function.name === 'memory' ? memoryTool(a, session) : 'BLOCKED: this review may only touch memory.';
      if (!/^(error:|BLOCKED)/.test(String(out))) changed.push(`${a.action || 'batch'} ${a.target || ''}`.trim());
      messages.push({ role: 'tool', tool_call_id: tc.id, content: String(out).slice(0, 1200) });
    }
  }
  const after = { notes: usageOf(session, 'notes'), profile: usageOf(session, 'profile') };
  log(`memory review: ${changed.length} change(s), notes ${before.notes.used}->${after.notes.used}, profile ${before.profile.used}->${after.profile.used}`);
  return { changed, before, after };
}

export const bumpMemoryTurn = (session) => { if (session) session.turnsSinceMemory = (session.turnsSinceMemory || 0) + 1; };
export const memoryReviewDue = (session) => !!(session && session.turnsSinceMemory >= MEMORY_REVIEW_TURNS);

export function scheduleMemoryReview(session, chatFn, log = () => {}) {
  if (!memoryReviewDue(session)) return false;
  session.turnsSinceMemory = 0;
  const snapshot = { messages: (session.messages || []).slice(-16), facts: (session.facts || []).slice(), profile: (session.profile || []).slice() };
  setTimeout(() => { runMemoryReview({ session: snapshot, chatFn, log }).then((r) => { if (!r?.error) { session.facts = snapshot.facts; session.profile = snapshot.profile; session.persist?.(); } }).catch((e) => log('memory review error: ' + String(e.message).slice(0, 120))); }, 50);
  return true;
}
