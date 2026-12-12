// Crews: named roles with their own goal and tool subset, a list of tasks with dependencies, and a
// manager that hands the work out in order and reports what actually finished. The behaviour is a port
// of the crew pattern (MIT, see THIRD-PARTY-NOTICES.md); it is built on Arow's own subordinate agents,
// runs in this one process, and adds no dependency and no hosted service.

import fs from 'node:fs';
import * as J from './jobstate.js';
import path from 'node:path';

const crewsDir = (root) => path.join(root, '.crews');
const crewPath = (root, name) => path.join(crewsDir(root), String(name).replace(/[^a-zA-Z0-9_-]/g, '-') + '.json');
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

// How a role's task is actually run. agent.js sets this to a real subordinate run; kept as a hook so the
// planning, ordering and refusal logic is testable without a model.
let runner = null;
export const setCrewRunner = (fn) => { runner = typeof fn === 'function' ? fn : null; };
export const hasCrewRunner = () => !!runner;

export function validateCrew(def = {}) {
  const name = slug(def.name || def.crew);
  if (!name) return { error: 'a crew needs a name' };
  const roles = Array.isArray(def.roles) ? def.roles : [];
  if (!roles.length) return { error: 'a crew needs at least one role' };
  const byName = new Map();
  for (const r of roles) {
    const rn = slug(r.name || r.role);
    if (!rn) return { error: 'every role needs a name' };
    if (byName.has(rn)) return { error: 'two roles are called "' + rn + '"; a crew cannot have two of the same name' };
    const goal = String(r.goal || r.prompt || '').trim();
    if (goal.length < 10) return { error: 'role "' + rn + '" needs a goal that says something (at least 10 characters)' };
    byName.set(rn, { name: rn, goal: goal.slice(0, 2000), tools: Array.isArray(r.tools) ? r.tools.map(String) : [], provider: String(r.provider || '').trim().toLowerCase(), model: String(r.model || '').trim() });
  }
  const tasks = Array.isArray(def.tasks) ? def.tasks : [];
  if (!tasks.length) return { error: 'a crew needs at least one task' };
  const seen = new Set();
  const out = [];
  for (const t of tasks) {
    const id = slug(t.id || t.name || t.description);
    if (!id) return { error: 'every task needs an id or a description to name it' };
    if (seen.has(id)) return { error: 'two tasks are called "' + id + '"' };
    seen.add(id);
    const desc = String(t.description || t.task || '').trim();
    if (desc.length < 5) return { error: 'task "' + id + '" needs a description of the work' };
    const role = slug(t.role || t.agent);
    if (!role) return { error: 'task "' + id + '" does not say which role does it' };
    if (!byName.has(role)) return { error: 'task "' + id + '" is given to role "' + role + '", which this crew does not have (it has: ' + [...byName.keys()].join(', ') + ')' };
    const depends = (Array.isArray(t.depends_on) ? t.depends_on : (t.depends_on ? [t.depends_on] : [])).map(slug).filter(Boolean);
    for (const d of depends) {
      if (d === id) return { error: 'task "' + id + '" depends on itself' };
      if (!tasks.some((x) => slug(x.id || x.name || x.description) === d)) return { error: 'task "' + id + '" depends on "' + d + '", which this crew does not have' };
    }
    out.push({ id, description: desc.slice(0, 2000), role, depends_on: [...new Set(depends)] });
  }
  // A cycle would deadlock the manager, so it is refused when the crew is defined, not at run time.
  const order = planOrder(out);
  if (order.error) return order;
  const manager = slug(def.manager);
  if (manager && !byName.has(manager)) return { error: 'the manager role "' + manager + '" is not one of this crew\'s roles' };
  return { crew: { name, manager: manager || null, roles: [...byName.values()], tasks: out, order: order.order, saved_at: new Date().toISOString() } };
}

// Dependency order, and a named refusal when the tasks cannot be ordered.
export function planOrder(tasks = []) {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const done = new Set(); const order = [];
  let guard = 0;
  while (order.length < tasks.length) {
    if (guard++ > tasks.length + 2) break;
    const ready = tasks.filter((t) => !done.has(t.id) && t.depends_on.every((d) => done.has(d) || !byId.has(d)));
    if (!ready.length) {
      const stuck = tasks.filter((t) => !done.has(t.id)).map((t) => t.id);
      return { error: 'these tasks depend on each other in a loop, so no order exists: ' + stuck.join(', ') };
    }
    for (const t of ready) { done.add(t.id); order.push(t.id); }
  }
  return { order };
}

export function saveCrew(root, def) {
  const v = validateCrew(def);
  if (v.error) return v;
  fs.mkdirSync(crewsDir(root), { recursive: true });
  fs.writeFileSync(crewPath(root, v.crew.name), JSON.stringify(v.crew, null, 2));
  return v;
}

export function loadCrew(root, name) {
  try { return JSON.parse(fs.readFileSync(crewPath(root, name), 'utf8')); } catch { return null; }
}

export function listCrews(root) {
  try { return fs.readdirSync(crewsDir(root)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)); } catch { return []; }
}

const runPath = (root, crew, runId) => path.join(crewsDir(root), 'runs', crew + '-' + runId + '.json');
const writeRun = (root, run) => {
  const p = runPath(root, run.crew, run.id);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(run, null, 2));
  return run;
};
export const readRun = (root, crew, runId) => { try { return JSON.parse(fs.readFileSync(runPath(root, crew, runId), 'utf8')); } catch { return null; } };

const brief = (run, task, role, crew) => {
  const earlier = run.tasks.filter((t) => t.status === 'done').map((t) => '- ' + t.id + ' (' + t.role + '): ' + String(t.result || '').slice(0, 600));
  return [
    'You are the "' + role.name + '" in a crew called "' + crew.name + '".',
    'Your role: ' + role.goal,
    '',
    'Your task (' + task.id + '): ' + task.description,
    earlier.length ? '\nWhat the crew has finished so far, so you do not redo it:\n' + earlier.join('\n') : '',
    '',
    'Do the task in your own workspace and report what you actually did. If you could not do something, say so plainly.',
  ].filter(Boolean).join('\n');
};

// The manager: it walks the dependency order and hands one task at a time to the role that owns it.
export async function runCrew(root, name, opts = {}) {
  const crew = loadCrew(root, name);
  if (!crew) return { error: 'no crew called "' + String(name || '').slice(0, 40) + '" (saved crews: ' + (listCrews(root).join(', ') || 'none') + ')' };
  if (!runner) return { error: 'no crew runner is wired in this build, so no role can actually work' };
  const runId = String(opts.runId || Date.now().toString(36));
  const run = writeRun(root, { id: runId, crew: crew.name, started_at: new Date().toISOString(), status: J.STATUS.running, tasks: crew.tasks.map((t) => ({ ...t, status: 'pending', result: '', agent: '' })), order: crew.order });
  const roleOf = (n) => crew.roles.find((r) => r.name === n);
  const plan = planOrder(crew.tasks);
  if (plan.error) { run.status = J.STATUS.failed; run.error = plan.error; run.failure = J.classifyError(plan.error); writeRun(root, run); return { error: plan.error, run }; }

  for (const id of plan.order) {
    const task = run.tasks.find((t) => t.id === id);
    const blocked = task.depends_on.filter((d) => { const dep = run.tasks.find((t) => t.id === d); return !dep || dep.status !== 'done'; });
    if (blocked.length) {
      task.status = 'blocked';
      task.result = 'not run: it needs ' + blocked.join(', ') + ' to finish first, and that did not finish';
      continue;
    }
    const role = roleOf(task.role);
    task.status = J.STATUS.running;
    writeRun(root, run);
    let r;
    try {
      r = await runner({ crew: crew.name, role, task, brief: brief(run, task, role, crew), root });
    } catch (e) { r = { error: String(e.message || e).slice(0, 200), failure: J.classifyError(e) }; }
    if (r && r.error) {
      // A task that failed carries the shared failure class, so a caller can tell a dead end from a wait:
      // a needs-user task is not retried, a transient one is worth trying again.
      task.status = J.STATUS.failed; task.error = r.error; task.failure = r.failure || J.classifyError(r.error);
      task.result = 'failed (' + task.failure + '): ' + r.error;
      continue;   // a failed task stops its dependents, not the whole crew
    }
    const unproven = (r && r.unproven) || [];
    task.status = unproven.length ? 'unproven' : J.STATUS.done;
    task.result = String((r && (r.result || r.summary)) || '(no report)').slice(0, 4000);
    task.agent = String((r && r.agent) || '');
    task.unproven = unproven;
    writeRun(root, run);
  }

  const failed = run.tasks.filter((t) => t.status === J.STATUS.failed || t.status === 'blocked');
  const unproven = run.tasks.filter((t) => t.status === 'unproven');
  run.status = failed.length ? (run.tasks.some((t) => t.status === J.STATUS.done) ? 'partial' : J.STATUS.failed) : (unproven.length ? 'unproven' : J.STATUS.done);
  if (failed.length) run.failure = failed.some((t) => t.failure === 'needs-user') ? J.FAILURE.needsUser : (failed.some((t) => t.failure === 'transient') ? J.FAILURE.transient : J.FAILURE.permanent);
  run.finished_at = new Date().toISOString();

  // The manager's own report: what finished, what did not, and why. Nothing is called done on a claim.
  const lines = ['crew "' + crew.name + '" run ' + runId + ': ' + run.tasks.filter((t) => t.status === 'done').length + '/' + run.tasks.length + ' tasks done (' + run.status + ')'];
  for (const t of run.tasks) {
    const mark = t.status === 'done' ? 'done' : t.status === 'unproven' ? 'done but unproven' : t.status;
    lines.push('- ' + t.id + ' [' + t.role + '] ' + mark + (t.error ? ' (' + t.error + ')' : '') + (t.result ? ': ' + String(t.result).replace(/\s+/g, ' ').slice(0, 220) : ''));
  }
  if (failed.length) lines.push('Not done, so not reported as done: ' + failed.map((t) => t.id).join(', '));
  run.report = lines.join('\n');
  writeRun(root, run);
  return { run, report: run.report };
}

export const crewStatus = (root, crew, runId) => {
  const r = readRun(root, crew, runId);
  return r ? { crew: r.crew, run: r.id, status: r.status, report: r.report || '', tasks: r.tasks.map((t) => ({ id: t.id, role: t.role, status: t.status, agent: t.agent, error: t.error || null })) } : null;
};

// ---- the tools ----
export async function crewTool(name, a = {}, ctx = {}) {
  const root = ctx.root || process.cwd();
  try {
    if (name === 'crew_define') {
      const v = saveCrew(root, a);
      if (v.error) return 'error: ' + v.error;
      const c = v.crew;
      return 'saved crew "' + c.name + '": ' + c.roles.length + ' role(s) (' + c.roles.map((r) => r.name).join(', ') + '), ' + c.tasks.length + ' task(s) in order: ' + c.order.join(' -> ') + (c.manager ? ', manager: ' + c.manager : '');
    }
    if (name === 'crew_run') {
      const r = await runCrew(root, a.crew, { runId: a.run_id });
      if (r.error) return 'error: ' + r.error;
      return r.report + '\n(run ' + r.run.id + ')';
    }
    if (name === 'crew_status') {
      const s = crewStatus(root, a.crew, a.run_id);
      if (!s) return 'error: no run ' + String(a.run_id || '').slice(0, 30) + ' for crew "' + String(a.crew || '').slice(0, 30) + '"';
      return 'crew ' + s.crew + ' run ' + s.run + ': ' + s.status + '\n' + s.tasks.map((t) => '- ' + t.id + ' [' + t.role + '] ' + t.status + (t.agent ? ' (' + t.agent + ')' : '')).join('\n') + (s.report ? '\n\n' + s.report : '');
    }
    if (name === 'crew_list') {
      const l = listCrews(root);
      if (!l.length) return 'no crews saved yet';
      return 'crews: ' + l.map((n) => { const c = loadCrew(root, n); return n + ' (' + (c ? c.roles.length + ' roles, ' + c.tasks.length + ' tasks' : 'unreadable') + ')'; }).join('; ');
    }
    return 'error: unknown tool ' + name;
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}

const g = (name, description, props = {}, required = []) => ({ name, description, parameters: { type: 'object', properties: props, required } });
export const TOOLS_CREW = [
  g('crew_define', 'Ek crew banao: roles (naam, goal, apne tools) aur tasks (kaun karega, kis par depend karta hai). Loop wala plan refuse hota hai.', {
    name: { type: 'string' },
    manager: { type: 'string', description: 'optional: is role ka naam jo kaam baant-ta hai' },
    roles: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, goal: { type: 'string' }, tools: { type: 'array', items: { type: 'string' } }, provider: { type: 'string' }, model: { type: 'string' } }, required: ['name', 'goal'] } },
    tasks: { type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, description: { type: 'string' }, role: { type: 'string' }, depends_on: { type: 'array', items: { type: 'string' } } }, required: ['description', 'role'] } },
  }, ['name', 'roles', 'tasks']),
  g('crew_run', 'Crew chalao: manager dependency order me ek-ek task us role ko deta hai. Jo finish nahi hua wo finish nahi bataya jayega.', { crew: { type: 'string' }, run_id: { type: 'string' } }, ['crew']),
  g('crew_status', 'Ek crew run ka haal: kaun sa task kis subordinate ne kiya aur kya status hai.', { crew: { type: 'string' }, run_id: { type: 'string' } }, ['crew', 'run_id']),
  g('crew_list', 'Saved crews ki list.', {}),
].map((t) => ({ type: 'function', function: t }));
export const CREWNAMES = new Set(TOOLS_CREW.map((t) => t.function.name));
