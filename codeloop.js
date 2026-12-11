// A code task loop and git as real tools: run a command, keep the output as an event, read the failure,
// fix it, run again, and only then report. Every step lands in a per-task event file, so a coding job that
// dies can be resumed from what actually happened instead of starting over and pretending it did not.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const TASKS = '.tasks';
const taskDir = (root, id) => path.join(root, TASKS, String(id || 'default').replace(/[^\w.-]/g, '_'));
const eventsFile = (root, id) => path.join(taskDir(root, id), 'events.jsonl');

export function logEvent(root, id, ev) {
  const dir = taskDir(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const row = { at: new Date().toISOString(), ...ev };
  fs.appendFileSync(eventsFile(root, id), JSON.stringify(row) + '\n');
  return row;
}

export function readEvents(root, id, limit = 40) {
  try {
    const lines = fs.readFileSync(eventsFile(root, id), 'utf8').trim().split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(Number(limit) || 40, 200))).map((l) => { try { return JSON.parse(l); } catch { return { raw: l }; } });
  } catch { return []; }
}

const inside = (root, p) => {
  const abs = path.resolve(root, String(p || '.'));
  if (abs !== path.resolve(root) && !abs.startsWith(path.resolve(root) + path.sep)) throw new Error('that path is outside the work dir');
  return abs;
};

const sh = (cmd, cwd, timeoutMs = 120000) => new Promise((res) => {
  execFile('bash', ['-lc', cmd], { cwd, timeout: timeoutMs, maxBuffer: 1 << 20 }, (e, so, se) => {
    const out = String(so || '') + String(se || '');
    res({ code: e && typeof e.code === 'number' ? e.code : e ? 1 : 0, out: out.slice(-8000), killed: !!(e && e.killed) });
  });
});

// A command run inside the work dir, captured as an event with its own observation.
export async function codeRun(a = {}, { root = process.cwd() } = {}) {
  const cmd = String(a.cmd || a.command || '').trim();
  if (!cmd) return 'error: what command should I run?';
  const task = String(a.task || 'default');
  const cwd = inside(root, a.cwd || '.');
  const t0 = Date.now();
  const r = await sh(cmd, cwd, Math.min(Number(a.timeout_s || 120), 600) * 1000);
  const secs = Math.round((Date.now() - t0) / 100) / 10;
  const ok = r.code === 0 && !r.killed;
  logEvent(root, task, { kind: 'run', cmd: cmd.slice(0, 300), code: r.code, ok, secs, out: r.out.slice(0, 2000) });
  const head = (ok ? 'passed' : r.killed ? 'killed after the time limit' : 'failed with exit ' + r.code) + ' in ' + secs + 's';
  return head + ' (task ' + task + ', ' + r.out.length + ' bytes of output)\n' + r.out.slice(-4000);
}

// What has already happened in this task, so a resumed job does not repeat it blind.
export function codeEvents(a = {}, { root = process.cwd() } = {}) {
  const task = String(a.task || 'default');
  const evs = readEvents(root, task, a.limit);
  if (!evs.length) return 'no events recorded yet for task ' + task;
  return 'task ' + task + ': ' + evs.length + ' event(s)\n' + evs.map((e) => {
    if (e.kind === 'run') return '- ' + e.at + ' run "' + String(e.cmd).slice(0, 80) + '" -> ' + (e.ok ? 'ok' : 'exit ' + e.code) + ' in ' + e.secs + 's';
    if (e.kind === 'git') return '- ' + e.at + ' git ' + e.action + ' -> ' + String(e.note || '').slice(0, 100);
    return '- ' + e.at + ' ' + JSON.stringify(e).slice(0, 160);
  }).join('\n');
}

const GIT_ACTIONS = ['status', 'diff', 'log', 'branch', 'add', 'commit', 'push'];

export async function gitTool(a = {}, { root = process.cwd(), pushAllowed } = {}) {
  const action = String(a.action || 'status').toLowerCase();
  if (!GIT_ACTIONS.includes(action)) return 'error: unknown git action "' + action + '". Use ' + GIT_ACTIONS.join(', ') + '.';
  const task = String(a.task || 'default');
  const cwd = inside(root, a.cwd || '.');
  const run = async (cmd) => sh(cmd, cwd, 60000);
  if (action === 'status') {
    const r = await run('git status --porcelain=v1 -b');
    logEvent(root, task, { kind: 'git', action, note: r.out.split('\n')[0] });
    const lines = r.out.trim().split('\n').filter(Boolean);
    if (!lines.length) return 'clean working tree';
    return lines.join('\n');
  }
  if (action === 'diff') {
    const staged = a.staged ? '--cached ' : '';
    const r = await run('git diff ' + staged + (a.path ? '-- ' + String(a.path).replace(/[^\w./-]/g, '') : '') + ' | head -400');
    logEvent(root, task, { kind: 'git', action, note: r.out.length + ' bytes' });
    return r.out.trim() || 'no changes';
  }
  if (action === 'log') {
    const n = Math.min(Number(a.count) || 10, 50);
    const r = await run('git log --oneline -n ' + n);
    return r.out.trim() || 'no commits yet';
  }
  if (action === 'branch') {
    const name = String(a.name || '').trim();
    if (!name) { const r = await run('git branch --show-current && git branch --list'); return r.out.trim(); }
    if (!/^[\w./-]{1,80}$/.test(name)) return 'error: that branch name is not usable';
    const r = await run('git checkout -b ' + name + ' 2>&1 || git checkout ' + name + ' 2>&1');
    logEvent(root, task, { kind: 'git', action, note: name });
    return r.out.trim() || 'on ' + name;
  }
  if (action === 'add') {
    const what = String(a.path || '.').replace(/[^\w./-]/g, '') || '.';
    const r = await run('git add ' + what);
    logEvent(root, task, { kind: 'git', action, note: what });
    return r.out.trim() || 'staged ' + what;
  }
  if (action === 'commit') {
    const msg = String(a.message || '').trim();
    if (!msg) return 'error: a commit needs a message';
    if (msg.length < 6) return 'error: that message is too short to mean anything later';
    const r = await run('git -c user.name=arow -c user.email=arow@localhost commit -m ' + JSON.stringify(msg.slice(0, 300)) + ' 2>&1');
    const ok = /files? changed|insertions?|create mode/.test(r.out);
    logEvent(root, task, { kind: 'git', action, note: ok ? 'committed' : r.out.slice(0, 120) });
    return ok ? 'committed: ' + r.out.split('\n').slice(0, 2).join(' ') : 'error: ' + r.out.trim().slice(0, 300);
  }
  // push: guarded on purpose. It never pushes to main or master, and it needs the caller to have a route.
  const branch = (await run('git branch --show-current')).out.trim();
  if (!branch) return 'error: not on a branch';
  if (/^(main|master)$/i.test(branch)) return 'error: refusing to push ' + branch + ' from a tool. The deploy path owns main.';
  if (typeof pushAllowed !== 'function') return 'error: no push route is configured here (no token for this repo), so nothing was pushed.';
  if (!(await pushAllowed())) return 'error: no push route is configured here (no token for this repo), so nothing was pushed.';
  const r = await run('git push -u origin ' + branch + ' 2>&1');
  logEvent(root, task, { kind: 'git', action, note: 'push ' + branch + ' ' + (r.code === 0 ? 'ok' : 'failed') });
  return r.code === 0 ? 'pushed ' + branch + ': ' + r.out.trim().split('\n').slice(-1)[0] : 'error: ' + r.out.trim().slice(0, 300);
}

export async function codeTool(name, a = {}, ctx = {}) {
  const root = ctx.root || process.cwd();
  try {
    if (name === 'code_run') return await codeRun(a, { root });
    if (name === 'code_events') return codeEvents(a, { root });
    if (name.startsWith('git_')) return await gitTool({ ...a, action: name.slice(4) }, { root, pushAllowed: ctx.pushAllowed });
    return 'error: unknown tool ' + name;
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 200); }
}

const g = (name, description, props = {}, required = []) => ({ name, description, parameters: { type: 'object', properties: props, required } });

export const TOOLS_CODE = [
  g('code_run', 'Ek command chalao code ke liye (tests, build, lint) work dir ke andar, aur output capture karo. Har run ek event ban jata hai, isliye adhoora coding job resume ho sakta hai.', { cmd: { type: 'string' }, cwd: { type: 'string' }, task: { type: 'string', description: 'task id, same rakho poore kaam me' }, timeout_s: { type: 'number' } }, ['cmd']),
  g('code_events', 'Is task me ab tak kya hua (runs aur git steps), taaki resume par andhera na ho.', { task: { type: 'string' }, limit: { type: 'number' } }, ['task']),
  g('git_status', 'Repo ka status aur current branch.', { task: { type: 'string' }, cwd: { type: 'string' } }),
  g('git_diff', 'Changes ka diff (staged=true staged ke liye, path se ek file).', { staged: { type: 'boolean' }, path: { type: 'string' }, task: { type: 'string' } }),
  g('git_log', 'Recent commits.', { count: { type: 'number' }, task: { type: 'string' } }),
  g('git_branch', 'Current branch, ya naya branch banao/switch karo (name do).', { name: { type: 'string' }, task: { type: 'string' } }),
  g('git_add', 'Files stage karo (path ya .).', { path: { type: 'string' }, task: { type: 'string' } }),
  g('git_commit', 'Staged changes commit karo, message ke saath.', { message: { type: 'string' }, task: { type: 'string' } }, ['message']),
  g('git_push', 'Branch push karo. main/master par kabhi nahi, aur bina route ke nahi.', { task: { type: 'string' } }),
].map((t) => ({ type: 'function', function: t }));
export const CODENAMES = new Set(TOOLS_CODE.map((t) => t.function.name));
