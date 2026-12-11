// Two real CLIs installed on this box, exposed as tools: sherlock (a username across public sites)
// and cli-hub from CLI-Anything (a catalogue of ready-made CLIs, plus install and launch).
//
// Both are third-party programs run as child processes, never reimplemented here. The result the
// model sees is the program's own stdout with its exit code, so a failure reads as a failure.
// sherlock-project: MIT, https://github.com/sherlock-project/sherlock
// CLI-Anything: Apache-2.0, https://github.com/HKUDS/CLI-Anything
import { execFile } from 'node:child_process';

const PYDIR = process.env.HUB_PYDIR || '/home/container/py/lib';
const PYEXE = process.env.HUB_PYTHON || 'python3';
const WORK = process.env.HUB_WORK || '/home/container/work';
// /tmp on this box is a 100 MB tmpfs, so every child gets a temp dir on the real disk instead.
const TMP = process.env.HUB_TMPDIR || '/home/container/tmp';

const clamp = (s, n) => {
  const t = String(s || '').replace(/\u001b\]8;;[^\u001b]*\u001b\\/g, '').replace(/\u001b\[[0-9;]*m/g, '').trim();
  return t.length > n ? t.slice(0, n) + '\n[cut at ' + n + ' chars]' : t;
};

// One python child process. `argv` is what the program would see after its own name.
export function runPy(argv, { timeout = 120000, code = null } = {}) {
  const started = Date.now();
  return new Promise((resolve) => {
    const args = code ? ['-c', code, ...argv] : ['-m', ...argv];
    execFile(PYEXE, args, {
      cwd: WORK,
      timeout,
      killSignal: 'SIGKILL',
      maxBuffer: 4 * 1024 * 1024,
      env: {
        ...process.env,
        PYTHONPATH: PYDIR,
        PYTHONUNBUFFERED: '1',
        PYTHONIOENCODING: 'utf-8',
        TMPDIR: TMP,
        NO_COLOR: '1',
      },
    }, (err, stdout, stderr) => {
      const secs = ((Date.now() - started) / 1000).toFixed(1);
      const killed = !!(err && (err.killed || err.signal));
      const rc = err ? (typeof err.code === 'number' ? err.code : (killed ? 'timeout' : 1)) : 0;
      resolve({ rc, secs, out: String(stdout || ''), err: String(stderr || ''), killed });
    });
  });
}

const CLIHUB_CODE = "import sys; sys.argv=['cli-hub']+sys.argv[1:]; from cli_hub.cli import main; main()";

// ---- sherlock: which public sites have this username ----
export async function sherlock(a = {}) {
  const user = String(a.username || a.user || '').trim().replace(/^@/, '');
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(user)) return 'error: username has to be 1-40 letters, digits, dot, dash or underscore';
  const rawSites = a.sites ?? a.site ?? '';
  const sites = (Array.isArray(rawSites) ? rawSites : String(rawSites).split(/[,\s]+/))
    .map((s) => String(s).trim()).filter(Boolean).slice(0, 12);
  for (const s of sites) if (!/^[A-Za-z0-9 ._-]{1,40}$/.test(s)) return 'error: site name "' + s.slice(0, 30) + '" is not a plain site name';
  const per = Math.min(30, Math.max(3, Number(a.timeout_s) || 10));
  const argv = [user, '--print-found', '--no-color', '--timeout', String(per)];
  for (const s of sites) argv.push('--site', s);
  // run the installed package as a module: sherlock_project ships __main__.py and no importable main()
  const r = await runPy(['sherlock_project', ...argv], { timeout: Math.min(300000, (Number(a.max_seconds) || 150) * 1000) });
  if (r.killed) return 'error: sherlock ran past ' + (Number(a.max_seconds) || 150) + 's and was stopped' + (sites.length ? ' (fewer sites makes it faster: pass sites)' : ' (pass sites to check a short list instead of all of them)');
  const text = r.out + (r.err ? '\n' + r.err : '');
  if (/No module named|ModuleNotFoundError/.test(text)) return 'error: sherlock is not installed in ' + PYDIR + ' (pip install --target ' + PYDIR + ' sherlock-project)';
  if (/Traceback \(most recent call last\)/.test(text)) return 'error: sherlock failed to run: ' + clamp(text.split('\n').slice(-4).join(' '), 400);
  const found = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\[\+\]\s*(.+?):\s*(\S+)\s*$/);
    if (m) found.push('- ' + m[1].trim() + ': ' + m[2]);
  }
  const total = (text.match(/Search completed with (\d+) results?/i) || [])[1];
  const head = found.length
    ? 'found ' + found.length + ' public profile' + (found.length === 1 ? '' : 's') + ' for "' + user + '"'
    : 'no public profile found for "' + user + '"' + (sites.length ? ' on ' + sites.join(', ') : ' on the sites sherlock checked');
  const tail = '(sherlock 0.16.2, ' + r.secs + 's, exit ' + r.rc + (total ? ', ' + total + ' results reported' : '') + (sites.length ? ', sites: ' + sites.join(', ') : ', all default sites') + ')';
  const noise = r.err && !/Warning: Could not load exclusions/.test(r.err) ? '\nstderr: ' + clamp(r.err, 400) : '';
  return head + '\n' + (found.slice(0, 60).join('\n') || '(nothing)') + '\n' + tail + noise;
}

// ---- cli-hub (CLI-Anything): the catalogue of ready CLIs, and running one ----
const CLI_ACTIONS = new Set(['list', 'search', 'can', 'info', 'install', 'launch', 'matrix', 'previews', 'update', 'uninstall']);
export async function cliAnything(a = {}) {
  const action = String(a.action || 'search').toLowerCase();
  if (!CLI_ACTIONS.has(action)) return 'error: action has to be one of ' + [...CLI_ACTIONS].join(', ');
  const name = String(a.name || a.query || a.task || '').trim();
  if (!name && !['list', 'previews'].includes(action)) return 'error: this action needs a name, query or task';
  const argv = [action];
  if (action === 'can') argv.push(name);
  else if (name) argv.push(...name.split(/\s+/).slice(0, 12));
  if (action === 'launch' && a.args) argv.push(...String(a.args).split(/\s+/).slice(0, 40));
  const cap = Math.min(300, Math.max(20, Number(a.max_seconds) || (action === 'launch' || action === 'install' ? 180 : 60)));
  const r = await runPy(argv, { timeout: cap * 1000, code: CLIHUB_CODE });
  const text = (r.out + (r.err ? '\n' + r.err : '')).trim();
  if (/No module named|ModuleNotFoundError/.test(text)) return 'error: cli-hub is not installed in ' + PYDIR + ' (pip install --target ' + PYDIR + ' cli-anything-hub)';
  if (r.killed) return 'error: cli-hub ' + action + ' ran past ' + cap + 's and was stopped; ' + (text ? 'its output so far:\n' + clamp(text, 3000) : 'no output');
  const body = clamp(text, 6000) || '(no output)';
  return 'cli-hub ' + argv.join(' ') + ' (exit ' + r.rc + ', ' + r.secs + 's):\n' + body;
}

export async function cliTool(name, a = {}) {
  try {
    if (name === 'sherlock') return await sherlock(a);
    if (name === 'cli_anything') return await cliAnything(a);
    return 'error: unknown tool ' + name;
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 300); }
}

export const TOOLS_CLI = [
  {
    name: 'sherlock',
    description: 'Ek username ka public footprint: kaunsi sites par woh username maujood hai, seedhe profile links ke saath (sherlock-project, MIT, keyless). Kisi ko dhoondhne ya naam check karne ke liye. Poore internet par slow hai, isliye sites dena behtar hai.',
    parameters: {
      type: 'object',
      properties: {
        username: { type: 'string', description: 'handle, e.g. torvalds' },
        sites: { type: 'string', description: 'optional comma-separated site names, e.g. "GitHub, Reddit, Instagram"' },
        timeout_s: { type: 'number', description: 'per-request seconds, default 10' },
        max_seconds: { type: 'number', description: 'hard stop for the whole run, default 150' },
      },
      required: ['username'],
    },
  },
  {
    name: 'cli_anything',
    description: 'CLI-Anything ka cli-hub: 200+ ready CLIs (blender, freecad, office, pdf, image...) dhoondo, dekho, install karo aur chalao, sab command line se. action: search/can/info/list/install/launch/matrix. Jab koi app bina GUI ke chalana ho.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: 'search | can | info | list | install | launch | matrix | previews' },
        name: { type: 'string', description: 'CLI name, search words, or the task for "can"' },
        args: { type: 'string', description: 'for launch: arguments to pass to the CLI' },
        max_seconds: { type: 'number', description: 'hard stop, default 60 (180 for install/launch)' },
      },
      required: ['action'],
    },
  },
].map((t) => ({ type: 'function', function: t }));
export const CLINAMES = new Set(TOOLS_CLI.map((t) => t.function.name));
