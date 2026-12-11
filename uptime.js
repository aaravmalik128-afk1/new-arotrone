// Uptime watch for his free hosts. Checks only the hosts on this list - never an arbitrary URL - and
// records each check in data/uptime.json so a "down" answer can be traced to a time.
import fs from 'node:fs';
import path from 'node:path';

const DATA = () => process.env.HUB_DATA || '/home/container/data';
const RECORD = () => path.join(DATA(), 'uptime.json');

// His free fleet. Order matters only for reading the report.
export const HOSTS = [
  { name: 'alwaysdata', url: 'https://site2.example.com/', role: 'static host + SSH worker' },
  { name: 'infinityfree-1', url: 'https://host1.example.com/', role: 'static host' },
  { name: 'infinityfree-2', url: 'https://host2.example.com/', role: 'static host' },
  { name: 'page.gd', url: 'https://site3.example.com/', role: 'static host' },
  { name: 'pythonanywhere', url: 'https://arownode.pythonanywhere.com/', role: 'python host' },
  { name: 'render-web', url: 'https://arow-health.onrender.com/', role: 'app host (sleeps when idle)' },
  { name: 'render-static', url: 'https://arow-health-static.onrender.com/', role: 'static host' },
  { name: 'cf-worker', url: 'https://arow-health.example-cf.workers.dev/', role: 'edge worker' },
  { name: 'cf-worker-node', url: 'https://arow-health-node.example-cf.workers.dev/', role: 'edge worker' },
  { name: 'netlify', url: 'https://arow-health.netlify.app/', role: 'static host' },
  { name: 'neocities', url: 'https://site.example.com/', role: 'static host' },
];

export const allowed = (url) => HOSTS.some((h) => h.url === url);

export function records() {
  try { return JSON.parse(fs.readFileSync(RECORD(), 'utf8')); } catch { return []; }
}

function save(rows) {
  fs.mkdirSync(DATA(), { recursive: true });
  const all = records();
  fs.writeFileSync(RECORD(), JSON.stringify(all.concat(rows).slice(-500), null, 0));
}

async function probe(h) {
  if (!allowed(h.url)) return { ...h, ok: false, status: 0, ms: 0, error: 'not on the watch list' };
  const t0 = Date.now();
  try {
    const r = await fetch(h.url, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(15000), headers: { 'user-agent': 'ArotronUptime/1' } });
    return { ...h, ok: r.status < 400, status: r.status, ms: Date.now() - t0 };
  } catch (e) {
    return { ...h, ok: false, status: 0, ms: Date.now() - t0, error: String(e?.name === 'TimeoutError' ? 'timeout after 15s' : (e?.message || e)).slice(0, 120) };
  }
}

export async function check() {
  const rows = await Promise.all(HOSTS.map(probe));
  const at = new Date().toISOString();
  save(rows.map((r) => ({ at, name: r.name, ok: r.ok, status: r.status, ms: r.ms, error: r.error || '' })));
  const up = rows.filter((r) => r.ok).length;
  const down = rows.filter((r) => !r.ok);
  const head = 'uptime: ' + up + '/' + rows.length + ' up at ' + at.replace('T', ' ').slice(0, 16) + ' UTC';
  if (!down.length) return head + '\nall hosts answered';
  return head + '\n' + down.map((r) => 'DOWN ' + r.name + ' (' + r.url + ') ' + (r.status ? 'http ' + r.status : r.error || 'no answer')).join('\n');
}

export function list() {
  const all = records();
  if (!all.length) return 'uptime: no checks recorded yet';
  const last = all[all.length - 1].at;
  const rows = all.filter((r) => r.at === last);
  return 'uptime, last check ' + last + ':\n' + rows.map((r) => [r.ok ? 'up  ' : 'DOWN', r.name.padEnd(16), r.status, r.ms + 'ms', r.error].filter(Boolean).join(' | ')).join('\n');
}

export function hosts() {
  return 'watching ' + HOSTS.length + ' hosts:\n' + HOSTS.map((h) => [h.name.padEnd(16), h.role, h.url].join(' | ')).join('\n');
}

export async function run(a = {}) {
  const act = String(a.action || 'check').toLowerCase();
  try {
    if (act === 'check' || act === 'run') return await check();
    if (act === 'list' || act === 'last') return list();
    if (act === 'hosts') return hosts();
    return 'uptime: unknown action ' + act + ' (use check, list or hosts)';
  } catch (e) {
    return 'uptime error: ' + (e?.message || e);
  }
}
