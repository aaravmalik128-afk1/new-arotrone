// Subordinate agents: a parent can hand a goal to an agent with its own prompt, its own tool subset and its
// own workspace that survives between runs, talk to it while it works, and read its result back.
// The behaviour is a port of the subordinate-agent pattern (MIT, see THIRD-PARTY-NOTICES.md); nothing from
// that project is vendored and its name appears nowhere in the product.
//
// The rule that matters: a parent's claim that its subordinate finished is checked against the
// subordinate's own recorded result, never believed.
import fs from 'node:fs';
import * as J from './jobstate.js';
import path from 'node:path';

const base = (root) => path.join(root, '.agents');
const agentDir = (root, id) => path.join(base(root), String(id || '').replace(/[^\w.-]/g, '_'));
const file = (root, id, name) => path.join(agentDir(root, id), name);
const safeName = (s) => String(s || '').trim().replace(/[^\w .-]/g, '').slice(0, 40);

export function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }

// ---- profiles: a stored prompt plus stored skills, selectable by name ----
export const PROFILE_DEFAULT = { name: 'worker', prompt: 'Do the job you are given, inside your workspace, and report what you actually did.', tools: [], skills: [] };

export function saveProfile(root, p = {}, { providerCheck } = {}) {
  const name = safeName(p.name);
  if (!name) return { error: 'a profile needs a name' };
  const prompt = String(p.prompt || '').trim();
  if (prompt.length < 10) return { error: 'a profile prompt has to say something real (at least 10 characters)' };
  const provider = String(p.provider || '').trim().toLowerCase();
  const model = String(p.model || '').trim();
  // a profile may name the API its agents run on, and a provider with no key is refused here, not at spawn
  if (provider) {
    const check = typeof providerCheck === 'function' ? providerCheck(provider, model) : null;
    if (check && check.error) return { error: check.error };
  }
  if (model && !provider) return { error: 'give a provider with that model, so it is clear which API runs it' };
  const prof = { name, prompt: prompt.slice(0, 4000), provider, model, tools: Array.isArray(p.tools) ? p.tools.map(String).slice(0, 40) : [], skills: Array.isArray(p.skills) ? p.skills.map(String).slice(0, 40) : [], saved_at: new Date().toISOString() };
  const dir = ensureDir(path.join(base(root), 'profiles'));
  fs.writeFileSync(path.join(dir, name + '.json'), JSON.stringify(prof, null, 2));
  return { profile: prof };
}

export function loadProfile(root, name) {
  const n = safeName(name);
  if (!n) return null;
  try { return JSON.parse(fs.readFileSync(path.join(base(root), 'profiles', n + '.json'), 'utf8')); } catch { return null; }
}

export function listProfiles(root) {
  try {
    return fs.readdirSync(path.join(base(root), 'profiles')).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5));
  } catch { return []; }
}

// ---- the record of one subordinate ----
const recPath = (root, id) => file(root, id, 'agent.json');
export const readAgent = (root, id) => { try { return JSON.parse(fs.readFileSync(recPath(root, id), 'utf8')); } catch { return null; } };
const writeAgent = (root, rec) => { ensureDir(agentDir(root, rec.id)); fs.writeFileSync(recPath(root, rec.id), JSON.stringify(rec, null, 2)); return rec; };

let newId = () => 'sub-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6);
export const setIdMaker = (fn) => { if (typeof fn === 'function') newId = fn; };

// The hub sets this once: how to actually run a subordinate. Kept as a hook so this module has no
// dependency on the agent loop and can be tested without a model.
let runner = null;
export const setSpawnRunner = (fn) => { runner = typeof fn === 'function' ? fn : null; };

export async function spawnAgent(a = {}, { root = process.cwd(), providerCheck } = {}) {
  const goal = String(a.goal || a.task || '').trim();
  if (goal.length < 5) return 'error: a subordinate needs a goal that says something';
  const prof = loadProfile(root, a.profile) || { ...PROFILE_DEFAULT, name: safeName(a.profile) || PROFILE_DEFAULT.name };
  // the API this subordinate will run on is settled before it starts, not after it fails
  const wantProvider = String(a.provider || prof.provider || '').trim().toLowerCase();
  const wantModel = String(a.model || prof.model || '').trim();
  if (wantProvider && typeof providerCheck === 'function') {
    const chk = providerCheck(wantProvider, wantModel);
    if (chk && chk.error) return 'error: ' + chk.error;
  }
  const id = newId();
  const dir = ensureDir(agentDir(root, id));
  const work = ensureDir(path.join(dir, 'work'));
  const rec = writeAgent(root, {
    id, goal: goal.slice(0, 2000), profile: prof.name, prompt: String(a.prompt || prof.prompt).slice(0, 4000),
    provider: String(a.provider || prof.provider || '').trim().toLowerCase(), model: String(a.model || prof.model || '').trim(),
    tools: Array.isArray(a.tools) ? a.tools.map(String) : prof.tools, skills: prof.skills,
    work, status: J.STATUS.running, created_at: new Date().toISOString(), result: null, unproven: [], attempts: 0, failure: null,
  });
  fs.writeFileSync(file(root, id, 'messages.jsonl'), '');
  if (!runner) { rec.status = J.STATUS.queued; writeAgent(root, rec); return 'spawned ' + id + ' (profile ' + prof.name + ', workspace ' + path.relative(root, work) + '); no runner is attached here, so it is queued, not started'; }
  // the run happens in the background; the parent reads the result with agent_result
  // The retry policy is the shared one (jobstate.js): only a transient failure is tried again, the wait
  // doubles, and it stops at MAX_ATTEMPTS. A permanent failure or one that needs him is not retried.
  const runWithRetry = async () => {
    let lastErr = null;
    for (let attempt = 1; attempt <= J.MAX_ATTEMPTS; attempt++) {
      const before = readAgent(root, id) || rec;
      before.attempts = attempt; writeAgent(root, before);
      try { return await runner({ ...rec, root }); }
      catch (e) {
        lastErr = e;
        const failure = J.classifyError(e);
        const cur = readAgent(root, id) || rec;
        cur.failure = failure; cur.error = String(e.message || e).slice(0, 400);
        writeAgent(root, cur);
        if (!J.shouldRetry({ status: J.STATUS.running, failure, attempts: attempt })) throw e;
        say(root, id, 'parent', 'attempt ' + attempt + ' failed (' + failure + '), retrying: ' + String(e.message || e).slice(0, 120));
        await new Promise((r) => setTimeout(r, J.backoffMs(attempt)));
      }
    }
    throw lastErr;
  };
  runWithRetry().then((r) => {
    const cur = readAgent(root, id) || rec;
    cur.status = r && r.summary ? J.STATUS.done : J.STATUS.failed;
    cur.result = r && r.summary ? String(r.summary).slice(0, 8000) : null;
    cur.steps = (r && r.steps) || 0;
    cur.unproven = (r && r.unproven) || [];
    cur.failure = cur.status === J.STATUS.failed ? (cur.failure || J.classifyError('no result')) : null;
    cur.finished_at = new Date().toISOString();
    writeAgent(root, cur);
    say(root, id, 'parent', 'result recorded: ' + (cur.result ? String(cur.result).slice(0, 200) : 'no result'));
  }).catch((e) => {
    const cur = readAgent(root, id) || rec;
    cur.status = J.STATUS.failed; cur.result = null; cur.error = String(e.message || e).slice(0, 400);
    cur.failure = J.classifyError(e);
    cur.finished_at = new Date().toISOString();
    writeAgent(root, cur);
  });
  return 'spawned ' + id + ' with profile ' + prof.name + (rec.provider ? ', running on ' + rec.provider + (rec.model ? ':' + rec.model : '') : '') + ', workspace ' + path.relative(root, work) + (rec.tools.length ? ', tools: ' + rec.tools.join(', ') : '') + '. It is running in the background; read it with agent_result ' + id + '.';
}

// ---- messages between parent and subordinate ----
export function say(root, id, from, text) {
  const line = { at: new Date().toISOString(), from: String(from || 'parent'), text: String(text || '').slice(0, 2000) };
  ensureDir(agentDir(root, id));
  fs.appendFileSync(file(root, id, 'messages.jsonl'), JSON.stringify(line) + '\n');
  return line;
}

export function inbox(root, id, limit = 20) {
  try {
    const rows = fs.readFileSync(file(root, id, 'messages.jsonl'), 'utf8').trim().split('\n').filter(Boolean).slice(-Math.max(1, Math.min(Number(limit) || 20, 100)));
    return rows.map((l) => { try { return JSON.parse(l); } catch { return { text: l }; } });
  } catch { return []; }
}

// ---- what the parent is allowed to believe ----
export function resultOf(root, id) {
  const rec = readAgent(root, id);
  if (!rec) return { status: 'missing', text: 'error: no subordinate called ' + String(id).slice(0, 40) };
  if (rec.status === 'running' || rec.status === 'queued') return { status: rec.status, text: 'subordinate ' + rec.id + ' is still ' + rec.status + ' (' + (rec.steps || 0) + ' steps so far). Its result is not ready, so nothing about it is proven yet.' };
  if (rec.status === 'failed') return { status: 'failed', text: 'subordinate ' + rec.id + ' failed' + (rec.error ? ': ' + rec.error : '') + '. Nothing it was asked to do can be reported as done.' };
  const un = (rec.unproven || []).length;
  return { status: rec.status, text: 'subordinate ' + rec.id + ' finished (' + (rec.steps || 0) + ' steps).' + (un ? ' It carries ' + un + ' unproven claim(s): ' + rec.unproven.join('; ') : '') + '\n' + String(rec.result || '(no summary)') };
}

// A parent that says "my subordinate finished it" gets checked here, not believed.
export function checkSubordinateClaim(root, ids = []) {
  const bad = [];
  for (const id of ids) {
    const rec = readAgent(root, id);
    if (!rec) { bad.push(id + ': no such subordinate'); continue; }
    if (rec.status !== 'done') { bad.push(id + ': ' + rec.status + ', not done'); continue; }
    if ((rec.unproven || []).length) bad.push(id + ': finished but carries unproven claims');
  }
  return bad;
}

// Subordinate ids a piece of text talks about, so a summary that mentions one can be checked.
export function idsInText(text) {
  return [...new Set([...String(text || '').matchAll(/\bsub-[a-z0-9-]{4,30}\b/gi)].map((m) => m[0]))];
}

// ---- the tools ----
export async function subTool(name, a = {}, ctx = {}) {
  const root = ctx.root || process.cwd();
  try {
    if (name === 'agent_spawn') return await spawnAgent(a, { root, providerCheck: ctx.providerCheck });
    if (name === 'agent_result') return resultOf(root, a.id).text;
    if (name === 'agent_list') {
      try {
        const ids = fs.readdirSync(base(root)).filter((d) => readAgent(root, d));
        if (!ids.length) return 'no subordinate agents yet';
        return ids.map((id) => { const r = readAgent(root, id); return '- ' + r.id + ' [' + r.status + '] ' + String(r.goal).slice(0, 70); }).join('\n');
      } catch { return 'no subordinate agents yet'; }
    }
    if (name === 'agent_say') {
      if (!readAgent(root, a.id)) return 'error: no subordinate called ' + String(a.id).slice(0, 40);
      const l = say(root, a.id, 'parent', a.message);
      return 'sent to ' + a.id + ': ' + String(l.text).slice(0, 120);
    }
    if (name === 'agent_inbox') {
      const rows = inbox(root, a.id, a.limit);
      if (!rows.length) return 'no messages for ' + String(a.id).slice(0, 40);
      return rows.map((m) => '- ' + m.at + ' ' + m.from + ': ' + String(m.text).slice(0, 200)).join('\n');
    }
    if (name === 'agent_report') {
      if (!readAgent(root, a.id)) return 'error: no subordinate called ' + String(a.id).slice(0, 40);
      const l = say(root, a.id, 'subordinate', a.message);
      return 'reported to the parent: ' + String(l.text).slice(0, 120);
    }
    if (name === 'profile_save') { const r = saveProfile(root, a, { providerCheck: ctx.providerCheck }); return r.error ? 'error: ' + r.error : 'saved profile ' + r.profile.name + ' (prompt ' + r.profile.prompt.length + ' chars' + (r.profile.tools.length ? ', tools: ' + r.profile.tools.join(', ') : '') + ')'; }
    if (name === 'profile_list') { const l = listProfiles(root); return l.length ? 'profiles: ' + l.join(', ') : 'no profiles saved yet (the built-in one is "worker")'; }
    if (name === 'profile_show') { const p = loadProfile(root, a.name); return p ? JSON.stringify(p, null, 2) : 'error: no profile called ' + String(a.name).slice(0, 40); }
    return 'error: unknown tool ' + name;
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}

const g = (name, description, props = {}, required = []) => ({ name, description, parameters: { type: 'object', properties: props, required } });
export const TOOLS_SUB = [
  g('agent_spawn', 'Ek subordinate agent ko goal do: apna prompt, apne tools aur apna workspace jo runs ke beech rehta hai. Background me chalta hai; result agent_result se padho.', { goal: { type: 'string' }, profile: { type: 'string' }, prompt: { type: 'string' }, provider: { type: 'string', description: 'which API to run on, e.g. groq' }, model: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } } }, ['goal']),
  g('agent_result', 'Subordinate ka asli recorded result (status ke saath). "Ho gaya" tabhi maano jab yahan done likha ho.', { id: { type: 'string' } }, ['id']),
  g('agent_list', 'Saare subordinate agents aur unka status.', {}),
  g('agent_say', 'Chalte hue subordinate ko message bhejo (steer karne ke liye).', { id: { type: 'string' }, message: { type: 'string' } }, ['id', 'message']),
  g('agent_inbox', 'Subordinate ke messages padho (uske reports aur parent ke messages).', { id: { type: 'string' }, limit: { type: 'number' } }, ['id']),
  g('agent_report', 'Subordinate ki taraf se parent ko progress report bhejo.', { id: { type: 'string' }, message: { type: 'string' } }, ['id', 'message']),
  g('profile_save', 'Named profile banao: stored prompt + tools + skills.', { name: { type: 'string' }, prompt: { type: 'string' }, provider: { type: 'string', description: 'API this profile runs on; a provider with no key is refused' }, model: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } }, skills: { type: 'array', items: { type: 'string' } } }, ['name', 'prompt']),
  g('profile_list', 'Saved profiles ki list.', {}),
  g('profile_show', 'Ek profile ka poora content.', { name: { type: 'string' } }, ['name']),
].map((t) => ({ type: 'function', function: t }));
export const SUBNAMES = new Set(TOOLS_SUB.map((t) => t.function.name));
