// Skill library: Arow writes and improves its own procedural skills.
// Layout adapted from an MIT-licensed agent skill design; the copyright and permission text of
// that project is kept in THIRD-PARTY-NOTICES.md, which ships with this file.
//
// One skill = one directory: <HUB_DATA>/skills/<name>/SKILL.md
//   plus optional references/, templates/, scripts/ files inside that directory.
// Only the name and a one-line description sit in the prompt (index()); the body is
// loaded on demand with use_skill, so the library can grow without eating context.
import fs from 'node:fs';
import path from 'node:path';

export const SKILLS_ROOT = () => path.join(process.env.HUB_DATA || '/home/container/data', 'skills');
const USAGE_FILE = () => path.join(SKILLS_ROOT(), '.usage.json');
const NAME_RE = /^[a-z][a-z0-9-]{2,39}$/;
const FILE_RE = /^(references|templates|scripts)\/[a-z0-9][a-z0-9._-]{0,60}$/;
const SECRET_RE = /(ghp_[A-Za-z0-9]{10,}|github_pat_|gsk_[A-Za-z0-9]{10,}|nvapi-|sk-or-v1-|AIza[0-9A-Za-z_-]{20,}|\b\d{8,10}:[A-Za-z0-9_-]{30,}|password\s*[:=]\s*\S|api[_-]?key\s*[:=]\s*\S)/i;
const MAX_BODY = 20000;
const MAX_FILE = 12000;
// Ported limits from mariagorskikh/open-instinct packages/server/src/skills.ts (MIT, see NOTICE):
// a whole skill may not exceed 64 KB, the library holds at most 500 skill directories, and the index is
// re-read from disk at most every 30 seconds instead of on every prompt build.
export const SKILL_MAX_BYTES = 64 * 1024;
export const SKILL_DIR_CAP = 500;
const INDEX_TTL_MS = 30000;
let __idxCache = { at: 0, list: null };
export function invalidateSkillIndex() { __idxCache = { at: 0, list: null }; }
export function skillBytes(name) {
  const root = path.join(SKILLS_ROOT(), String(name));
  let total = 0;
  const walk = (dir) => {
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const f = path.join(dir, e.name);
      if (e.isDirectory()) walk(f);
      else { try { total += fs.statSync(f).size; } catch {} }
    }
  };
  walk(root);
  return total;
}

const ensure = (d) => { try { fs.mkdirSync(d, { recursive: true }); } catch {} };

// ---- usage sidecar: counters and lifecycle, kept out of SKILL.md so user text stays clean ----
function usage() {
  try { return JSON.parse(fs.readFileSync(USAGE_FILE(), 'utf8')); } catch { return {}; }
}
function saveUsage(u) { ensure(SKILLS_ROOT()); try { fs.writeFileSync(USAGE_FILE(), JSON.stringify(u)); } catch {} try { invalidateSkillIndex(); } catch {} }
function bump(name, field) {
  const u = usage(); const e = (u[name] ||= { loads: 0, edits: 0, created_by: 'agent', state: 'active', pinned: false });
  e[field] = (e[field] || 0) + 1; e.last_used = new Date().toISOString(); saveUsage(u); return e;
}
export const isPinned = (name) => !!usage()[name]?.pinned;
export const bumpLoad = (name) => { if (name) bump(String(name), 'loads'); };

// ---- frontmatter: name / description / tags, then the body ----
export function parseSkill(text) {
  const t = String(text || '');
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(t);
  if (!m) return { meta: {}, body: t };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([a-zA-Z_]+):\s*(.*)$/.exec(line.trim());
    if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, '');
  }
  return { meta, body: t.slice(m[0].length) };
}

export function listSkills({ fresh = false } = {}) {
  if (!fresh && __idxCache.list && Date.now() - __idxCache.at < INDEX_TTL_MS) return __idxCache.list;
  const root = SKILLS_ROOT(); const u = usage(); const out = [];
  let dirs = [];
  try { dirs = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name); } catch { return out; }
  for (const name of dirs) {
    const file = path.join(root, name, 'SKILL.md');
    if (!fs.existsSync(file)) continue;
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const { meta } = parseSkill(text);
    const files = [];
    for (const sub of ['references', 'templates', 'scripts']) {
      try { for (const f of fs.readdirSync(path.join(root, name, sub))) files.push(`${sub}/${f}`); } catch {}
    }
    const e = u[name] || {};
    out.push({ name, description: String(meta.description || '').slice(0, 200), tags: String(meta.tags || ''), files, state: e.state || 'active', pinned: !!e.pinned, loads: e.loads || 0, edits: e.edits || 0 });
  }
  const sorted = out.sort((a, b) => a.name.localeCompare(b.name));
  __idxCache = { at: Date.now(), list: sorted };
  return sorted;
}

// The prompt index: one line per skill, class-level names only.
export function index() {
  return listSkills().map((s) => `- ${s.name}: ${s.description || '(no description)'}${s.state !== 'active' ? ' [' + s.state + ']' : ''}${s.files.length ? ' [' + s.files.length + ' extra file(s)]' : ''}`).join('\n');
}

export function readSkill(name, filePath) {
  const n = String(name || '').toLowerCase().trim();
  if (!NAME_RE.test(n)) return '';
  const file = filePath ? path.join(SKILLS_ROOT(), n, String(filePath)) : path.join(SKILLS_ROOT(), n, 'SKILL.md');
  if (!file.startsWith(path.join(SKILLS_ROOT(), n))) return '';
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

// ---- the write path ----
const refuse = (m) => 'error: ' + m;

function guardContent(kind, text) {
  if (SECRET_RE.test(text)) return 'that text looks like it contains a secret (key, token, password). Skills are plain text and must never hold one; keep the secret in the hub keys and write only how to use it.';
  if (/^\s*UPDATE\s*:/im.test(text)) return 'do not append "UPDATE:" blocks; fix the sentence that is wrong instead, in place.';
  return null;
}

export function createSkill({ name, description, body, tags }) {
  const n = String(name || '').toLowerCase().trim();
  if (!NAME_RE.test(n)) return refuse('name must be 3-40 chars, lowercase a-z, digits and dashes, starting with a letter');
  if (listSkills({ fresh: true }).length >= SKILL_DIR_CAP) return refuse('the skill library is full at ' + SKILL_DIR_CAP + ' skills; delete one before adding another');
  if (listSkills().some((s) => s.name === n)) return refuse(`a skill named "${n}" already exists. Extend it (action patch or write_file) instead of creating a second one.`);
  const desc = String(description || '').trim().slice(0, 200);
  if (desc.length < 10) return refuse('give a one-line description of when to use this skill (10+ chars)');
  const text = String(body || '').trim();
  const bad = guardContent('skill', text); if (bad) return refuse(bad);
  if (text.length < 80) return refuse('the body is too short. Write the actual procedure: steps in order, the commands that work, and the pitfalls.');
  if (text.length > MAX_BODY) return refuse(`body too long (${text.length} > ${MAX_BODY} chars). Put depth in references/ files.`);
  const dir = path.join(SKILLS_ROOT(), n); ensure(dir);
  const fm = `---\nname: ${n}\ndescription: ${desc}${tags ? '\ntags: ' + String(tags).slice(0, 120) : ''}\n---\n\n`;
  fs.writeFileSync(path.join(dir, 'SKILL.md'), fm + text + '\n');
  const u = usage(); u[n] = { loads: 0, edits: 1, created_by: 'agent', state: 'active', pinned: false, created: new Date().toISOString(), last_used: new Date().toISOString() }; saveUsage(u);
  return `skill "${n}" created (${text.length} chars). It is in your prompt index now; load it with use_skill name=${n}. Skills: ${listSkills().length}`;
}

export function patchSkill({ name, old_string, new_string }, ctx = {}) {
  const n = String(name || '').toLowerCase().trim();
  const cur = readSkill(n);
  if (!cur) return refuse(`no skill named "${n}"`);
  if (!ctx.reads?.has(n)) return refuse(`read it first: call use_skill name=${n} in this same turn, then patch. Content quoted earlier in the chat does not count.`);
  const o = String(old_string ?? ''); const nw = String(new_string ?? '');
  if (!o) return refuse('old_string is required (the exact text to replace)');
  const count = cur.split(o).length - 1;
  if (count === 0) return refuse('old_string does not appear in that skill. Read it again and copy the exact span, including punctuation.');
  if (count > 1) return refuse(`old_string appears ${count} times. Include more surrounding text so it is unique.`);
  const next = cur.replace(o, nw);
  if (next.length > MAX_BODY) return refuse(`the patched skill would be ${next.length} chars (max ${MAX_BODY}). Move detail into a references/ file or shorten.`);
  const bad = guardContent('skill', nw); if (bad) return refuse(bad);
  fs.writeFileSync(path.join(SKILLS_ROOT(), n, 'SKILL.md'), next);
  bump(n, 'edits');
  return `skill "${n}" patched (${cur.length} -> ${next.length} chars).`;
}

export function writeSkillFile({ name, file_path, content }, ctx = {}) {
  const n = String(name || '').toLowerCase().trim();
  const fp = String(file_path || '').trim();
  if (!NAME_RE.test(n)) return refuse('bad skill name');
  if (!FILE_RE.test(fp)) return refuse('file_path must be references/<topic>.md, templates/<name>.<ext> or scripts/<name>.<ext>');
  const dir = path.join(SKILLS_ROOT(), n);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) return refuse(`no skill named "${n}" (create it first)`);
  const target = path.join(dir, fp);
  if (fs.existsSync(target) && !ctx.reads?.has(n + '/' + fp)) return refuse(`that file already exists. Read it first (use_skill name=${n} file=${fp}), then write.`);
  const text = String(content ?? '');
  if (text.length > MAX_FILE) return refuse(`file too long (${text.length} > ${MAX_FILE} chars)`);
  const bad = guardContent('file', text); if (bad) return refuse(bad);
  ensure(path.dirname(target));
  fs.writeFileSync(target, text);
  bump(n, 'edits');
  return `wrote ${fp} in skill "${n}" (${text.length} chars).`;
}

export function deleteSkill({ name }, ctx = {}) {
  const n = String(name || '').toLowerCase().trim();
  if (!fs.existsSync(path.join(SKILLS_ROOT(), n, 'SKILL.md'))) return refuse(`no skill named "${n}"`);
  if (isPinned(n)) return refuse(`"${n}" is pinned; it will not be deleted`);
  if (!ctx.reads?.has(n)) return refuse(`read it first (use_skill name=${n}) before deleting`);
  fs.rmSync(path.join(SKILLS_ROOT(), n), { recursive: true, force: true });
  const u = usage(); delete u[n]; saveUsage(u);
  return `skill "${n}" deleted. Skills left: ${listSkills().length}`;
}

// One entry point for the tool call. ctx.reads is the read-before-write ledger for this turn.
export function manageSkill(action, a = {}, ctx = {}) {
  switch (String(action)) {
    case 'create': return createSkill(a);
    case 'patch': return patchSkill(a, ctx);
    case 'write_file': return writeSkillFile(a, ctx);
    case 'delete': return deleteSkill(a, ctx);
    case 'list': return index() || 'no skills yet';
    case 'read': { const t = readSkill(a.name, a.file_path); if (t) ctx.reads?.add(a.file_path ? a.name + '/' + a.file_path : String(a.name).toLowerCase()); return t ? t.slice(0, MAX_FILE) : refuse('no such skill or file'); }
    default: return refuse('action must be create, patch, write_file, delete, read or list');
  }
}

export const TOOLS_SKILLS = [
  { type: 'function', function: { name: 'skill_manage', description: 'Write and improve your own skills (procedures you reuse). One skill = a directory with SKILL.md plus optional references/, templates/, scripts/. Actions: create (name, description, body), patch (name, old_string, new_string - read it with use_skill in this same turn first), write_file (name, file_path, content), delete (name), read (name, file_path), list. Prefer patching an existing skill over creating a near-duplicate. Never put secrets in a skill.', parameters: { type: 'object', properties: { action: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, body: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, file_path: { type: 'string' }, content: { type: 'string' } }, required: ['action'] } } },
];
export const SKILL_TOOL_NAMES = new Set(['skill_manage']);

// ---- the learning loop: count tool work, and when enough has piled up, review the turn ----
export const SKILL_NUDGE_INTERVAL = Number(process.env.HUB_SKILL_NUDGE || 10);
export const bumpSkillIter = (session) => { if (session) session.itersSinceSkill = (session.itersSinceSkill || 0) + 1; };
export const skillReviewDue = (session) => !!(session && session.itersSinceSkill >= SKILL_NUDGE_INTERVAL);

// The review prompt carries the rules that make a skill library useful instead of a pile of
// session notes. Substance follows the MIT-licensed review contract named in THIRD-PARTY-NOTICES.md.
export const REVIEW_PROMPT = `You are reviewing a finished turn to update the skill library. This is a separate, quiet pass: the chat is already over and the person is not waiting.

Be active. Most turns that did real work produce at least one small update. Doing nothing is a missed chance, not a neutral result.

What a skill is: the instructions for doing a CLASS of task the right way for this user - the steps in order, the tools and commands that work, the order, his preferences for how the result should look, and the pitfalls that cost time. A future session should follow it and get it right first time.

Rules for what you write:
- Procedure first: numbered steps with the concrete tool calls and commands. A pitfall attaches to the step it affects.
- A pitfall is a general rule plus one clause of why, in the imperative. Not a story of what happened today.
- No dates, job numbers, ticket ids or quoted chat text as content. The rule must stand without the incident.
- The same lesson twice is one rule. Search the skill first and strengthen the existing sentence.
- Do not restate what the tool descriptions or the system rules already teach.
- Fix a wrong sentence in place. Never append "UPDATE: actually...".
- Always-on rules (his standing preferences, gates that apply every time) go in SKILL.md whole; references/ is for depth needed only sometimes, named by topic.

Order of preference, take the first that fits:
1. Patch a skill that was loaded this turn (use_skill was called for it). Read it again in this turn before patching.
2. Patch an existing class-level skill that covers the territory.
3. Add a support file under an existing skill: references/<topic>.md for depth, templates/<name> for a starter file, scripts/<name> for something re-runnable.
4. Create a new class-level skill, only when nothing existing covers the class. The name must describe the class, never today's task, an error string or a version.

Do not capture any of these:
- Environment failures: missing binaries, not installed yet, unconfigured keys, "command not found". He can fix those; they are not rules.
- Claims that a tool is broken or does not work. Those harden into refusals that outlive the real problem.
- One-off task narratives ("summarise today's news") - not a class of work.
- Attempts that never worked. If the turn ended without a method that actually worked, write nothing, or only the working method if you are confident of it from evidence in the turn. Never dress up dead ends as a workflow.

If he corrected your style, format, length or approach, the fix belongs in the skill body that governs that task, not only in memory.

When the library is fine as it is, answer exactly: NOTHING TO SAVE`;

function tail(messages, max = 6000) {
  const keep = [];
  for (const m of messages.slice(1)) {
    if (m.role === 'user' && typeof m.content === 'string') keep.push('USER: ' + m.content.slice(0, 600));
    else if (m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) keep.push('AROW: ' + m.content.slice(0, 600));
    else if (m.role === 'tool') keep.push('TOOL RESULT: ' + String(m.content || '').slice(0, 300));
  }
  let s = ''; for (const line of keep.reverse()) { if (s.length + line.length > max) break; s = line + '\n' + s; }
  return s;
}

// Runs the review in the background. chatFn is injected so this can be tested without a provider.
export async function runSkillReview({ session, chatFn, log = () => {} } = {}) {
  if (!session || typeof chatFn !== 'function') return { skipped: 'no session or chat' };
  const before = listSkills().length;
  const reads = new Set();
  const messages = [
    { role: 'system', content: REVIEW_PROMPT + '\n\nCurrent skill index:\n' + (index() || '(empty)') },
    { role: 'user', content: 'The turn to review:\n\n' + tail(session.messages) + '\n\nUpdate the library, or answer NOTHING TO SAVE.' },
  ];
  const changed = [];
  for (let step = 0; step < 4; step++) {
    let r;
    try { r = await chatFn(messages, { tools: TOOLS_SKILLS, role: 'agent', timeoutMs: 30000 }); } catch (e) { return { error: 'review model failed: ' + String(e.message).slice(0, 120), changed }; }
    const m = r?.message || {};
    messages.push({ role: 'assistant', content: m.content ?? '', tool_calls: m.tool_calls?.length ? m.tool_calls : undefined });
    if (!m.tool_calls?.length) break;
    for (const tc of m.tool_calls) {
      let a = {}; try { a = JSON.parse(tc.function.arguments || '{}'); } catch {}
      let out;
      if (tc.function.name === 'skill_manage') out = manageSkill(a.action, a, { origin: 'review', reads });
      else if (tc.function.name === 'use_skill' || tc.function.name === 'skill_read') { out = readSkill(a.name, a.file_path) || 'error: no such skill'; if (!/^error:/.test(out)) reads.add(a.file_path ? a.name + '/' + a.file_path : String(a.name).toLowerCase()); }
      else out = 'BLOCKED: this review may only touch skills (skill_manage, use_skill). Nothing else is available here.';
      if (!/^(error:|BLOCKED)/.test(String(out))) changed.push(`${tc.function.name} ${a.action || ''} ${a.name || ''}`.trim());
      messages.push({ role: 'tool', tool_call_id: tc.id, content: String(out).slice(0, 2000) });
    }
  }
  const after = listSkills().length;
  log(`skill review: ${changed.length} change(s), library ${before} -> ${after}`);
  // A review that only writes to the console cannot be checked afterwards, so every review leaves one line on
  // disk: what changed and how the library moved. This is the curator's own record.
  try {
    const dir = process.env.HUB_WORK || '/home/container/work';
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'skillreview.log'), JSON.stringify({ ts: new Date().toISOString(), changed: changed.slice(0, 10), before, after }) + '\n');
  } catch {}
  return { changed, before, after };
}

// Called from the agent loop when a turn ended with enough tool work behind it.
export function scheduleSkillReview(session, chatFn, log) {
  if (!skillReviewDue(session)) return false;
  session.itersSinceSkill = 0;
  const snapshot = { messages: session.messages.slice(), facts: session.facts ? session.facts.slice() : [] };
  setTimeout(() => { runSkillReview({ session: snapshot, chatFn, log }).catch((e) => (log || console.log)('skill review error: ' + String(e.message).slice(0, 120))); }, 50);
  return true;
}
