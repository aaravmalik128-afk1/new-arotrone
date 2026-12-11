// Preview deploy: take a page the hub just built and put it on a free host, then hand back a URL.
// Today there is exactly one adapter, alwaysdata, over the same SSH worker the hub already uses
// (data/rshell.mjs). Every deploy is recorded in data/deploys.json so a link can always be traced back
// to a host, a path and a time. Nothing here can write outside ~/www/<slug>/.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const DATA = () => process.env.HUB_DATA || '/home/container/data';
const RSHELL = () => process.env.HUB_RSHELL || '/home/container/data/rshell.mjs';
const RECORD = () => path.join(DATA(), 'deploys.json');
const CHUNK = 3000;
// Host details come from the environment so a fork can point them at its own boxes, and a test can point
// them at fixture names instead of the owner's real fleet. With nothing set, this hub's own fleet is used.
const ENV = (k, d) => { const v = String(process.env[k] ?? '').trim(); return v || d; };

// Every free host in his fleet, with the role it should play and whether this hub can actually reach it.
// Only a host with an adapter is ever used; the rest are listed so the gap is visible instead of guessed.
export const HOSTS = [
  { id: 'alwaysdata', role: 'static host, always on, SSH worker', adapter: 'ssh', public: ENV('HUB_DEPLOY_ALWAYSDATA_PUBLIC', 'https://site2.example.com'), root: ENV('HUB_DEPLOY_ALWAYSDATA_ROOT', '~/www') },
  { id: 'neocities', role: 'static host, 1 GB', adapter: 'nc', public: ENV('HUB_DEPLOY_NEOCITIES_PUBLIC', 'https://site.example.com') },
  { id: 'netlify', role: 'static host, 300 credits/mo', adapter: 'nl', public: 'https://previews.example.com', site: '00000000-0000-0000-0000-000000000000' },
  { id: 'cf-worker', role: 'edge worker, 100k req/day', adapter: 'cf', public: 'https://{name}.{subdomain}.workers.dev', account: '00000000000000000000000000000000' },
  { id: 'render-static', role: 'static host, never sleeps', adapter: null, public: 'https://arow-health-static.onrender.com', needs: 'no static site in this Render account - its one service is a Node app whose deploy is failing, and a deploy hook there cannot publish a page' },
  { id: 'pythonanywhere', role: 'python host, 512 MB disk', adapter: 'pa', public: ENV('HUB_DEPLOY_PA_PUBLIC', 'https://arownode.pythonanywhere.com') },
  { id: 'infinityfree-1', role: 'PHP host, 5 GB disk', adapter: 'ftp', public: 'https://host1.example.com', ftpHost: 'ftpupload.net', ftpUser: 'ftpuser1', pwFile: 'ftp-infinityfree-1' },
  { id: 'infinityfree-2', role: 'PHP host, 5 GB disk', adapter: 'ftp', public: 'https://host2.example.com', ftpHost: 'ftpupload.net', ftpUser: 'ftpuser2', pwFile: 'ftp-infinityfree-2' },
  { id: 'page.gd', role: 'static host', adapter: 'ftp', public: 'https://site3.example.com', ftpHost: 'ftpupload.net', ftpUser: 'ftpuser3', pwFile: 'ftp-pagegd' },
  { id: 'render-web', role: 'app host, sleeps when idle', adapter: null, public: 'https://arow-health.onrender.com', needs: 'no app named arow-health in this Render account' },
  { id: 'cf-worker-node', role: 'edge worker', adapter: 'cf', public: 'https://arow-health-node.example-cf.workers.dev', account: '00000000000000000000000000000000' },
];

export const wired = () => HOSTS.filter((h) => h.adapter);

const CF_TOKEN_FILE = () => path.join(DATA(), 'cftoken');
function cfToken() {
  try { const t = fs.readFileSync(CF_TOKEN_FILE(), 'utf8').trim(); return t || ''; } catch { return ''; }
}

const NL_TOKEN_FILE = () => path.join(DATA(), 'nltoken');
const NL_PAGES = () => path.join(DATA(), 'nl-pages');
function nlToken() {
  try { const t = fs.readFileSync(NL_TOKEN_FILE(), 'utf8').trim(); return t || ''; } catch { return ''; }
}

const NC_TOKEN_FILE = () => path.join(DATA(), 'nctoken');
function ncToken() {
  try { const t = fs.readFileSync(NC_TOKEN_FILE(), 'utf8').trim(); return t || ''; } catch { return ''; }
}

const PA_TOKEN_FILE = () => path.join(DATA(), 'patoken');
const PA_USER = ENV('HUB_PA_USER', 'arownode');
const PA_DOMAIN = ENV('HUB_PA_DOMAIN', 'arownode.pythonanywhere.com');
const PA_ROOT = ENV('HUB_PA_ROOT', '/home/arownode/mysite/static');
// The SSH host's home directory, used for the path recorded with every deploy.
const SSH_HOME = ENV('HUB_DEPLOY_SSH_HOME', '/home/arownode');
function paToken() {
  try { const t = fs.readFileSync(PA_TOKEN_FILE(), 'utf8').trim(); return t || ''; } catch { return ''; }
}

// PythonAnywhere: the free account has one Flask app whose static folder is served at /static.
// Upload the page there, then reload the app - the static route does not see a new directory until reload.
async function deployPa(host, { name, html }) {
  const token = paToken();
  if (!token) throw new Error('pythonanywhere token missing: data/patoken');
  const s = slug(name);
  const file = PA_ROOT + '/' + s + '/index.html';
  const api = 'https://www.pythonanywhere.com/api/v0/user/' + PA_USER;
  const fd = new FormData();
  fd.append('content', new Blob([String(html)], { type: 'text/html' }), 'index.html');
  let up;
  try {
    up = await fetch(api + '/files/path' + file, { method: 'POST', headers: { Authorization: 'Token ' + token }, body: fd });
  } catch (e) {
    throw new Error('pythonanywhere unreachable: ' + (e?.message || e));
  }
  const utext = await up.text();
  if (!up.ok) throw new Error('pythonanywhere upload failed: http ' + up.status + ' ' + utext.slice(0, 120));
  const rl = await fetch(api + '/webapps/' + PA_DOMAIN + '/reload/', { method: 'POST', headers: { Authorization: 'Token ' + token } });
  const rtext = await rl.text();
  if (!rl.ok) throw new Error('pythonanywhere reload failed: http ' + rl.status + ' ' + rtext.slice(0, 120));
  return { name: s, host: host.id, path: file, url: host.public + '/static/' + s + '/index.html', bytes: Buffer.byteLength(String(html), 'utf8'), at: new Date().toISOString() };
}

const FTPUP = () => process.env.HUB_FTPUP || '/home/container/data/ftpup.py';

// The three InfinityFree / page.gd sites share one FTP host; each account has its own user and its own
// password file under data/. htdocs is the web root, so the page goes to htdocs/<slug>/index.html and
// nothing else can be touched. The uploader is a small python helper because node has no FTP client here.
async function deployFtp(host, { name, html }) {
  const s = slug(name);
  const pw = path.join(DATA(), host.pwFile);
  if (!fs.existsSync(pw)) throw new Error('ftp password file missing: data/' + host.pwFile);
  const local = path.join('/tmp', 'ftp-' + s + '.html');
  fs.writeFileSync(local, String(html));
  const remote = 'htdocs/' + s + '/index.html';
  const out = await new Promise((resolve) => {
    execFile('python3', [FTPUP(), host.ftpHost, host.ftpUser, pw, local, remote], { timeout: 90000, maxBuffer: 1e6 }, (e, so, se) => resolve(String(so || '') + String(se || '')));
  });
  if (!/^uploaded /m.test(out)) throw new Error('ftp upload failed: ' + out.trim().slice(0, 200));
  return { name: s, host: host.id, path: remote, url: host.public + '/' + s + '/', bytes: Buffer.byteLength(String(html), 'utf8'), at: new Date().toISOString() };
}

// Neocities: one multipart upload, field name is the path on the site. The key is site-wide write access,
// so the path is always <slug>/index.html and never the site root - the root index.html is his front page.
async function deployNc(host, { name, html }) {
  const token = ncToken();
  if (!token) throw new Error('neocities api key missing: data/nctoken');
  const s = slug(name);
  const file = s + '/index.html';
  const fd = new FormData();
  fd.append(file, new Blob([String(html)], { type: 'text/html' }), 'index.html');
  let res;
  try {
    res = await fetch('https://neocities.org/api/upload', { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: fd });
  } catch (e) {
    throw new Error('neocities unreachable: ' + (e?.message || e));
  }
  const text = await res.text();
  let j = {};
  try { j = JSON.parse(text); } catch {}
  if (!res.ok || j.result !== 'success') {
    throw new Error('neocities upload failed: ' + (j.message || ('http ' + res.status + ' ' + text.slice(0, 120))));
  }
  return { name: s, host: host.id, path: '/' + file, url: host.public + '/' + s + '/', bytes: Buffer.byteLength(String(html), 'utf8'), at: new Date().toISOString() };
}

// Netlify: a deploy replaces the whole site, so every page this hub has put there is re-sent together.
// Pages are kept in data/nl-pages/<slug>.html, which is outside the git checkout.
async function deployNl(host, { name, html }) {
  const token = nlToken();
  if (!token) throw new Error('netlify token missing: data/nltoken');
  const s = slug(name);
  fs.mkdirSync(NL_PAGES(), { recursive: true });
  fs.writeFileSync(path.join(NL_PAGES(), s + '.html'), html);
  const pages = fs.readdirSync(NL_PAGES()).filter((f) => f.endsWith('.html'));
  const files = {};
  const bodies = {};
  for (const f of pages) {
    const body = fs.readFileSync(path.join(NL_PAGES(), f), 'utf8');
    const p_ = '/' + f.replace(/\.html$/, '') + '/index.html';
    const sha = crypto.createHash('sha1').update(body).digest('hex');
    files[p_] = sha;
    bodies[p_] = body;
  }
  const api = 'https://api.netlify.com/api/v1';
  const dres = await fetch(api + '/sites/' + host.site + '/deploys', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ files }),
  });
  const dj = await dres.json().catch(() => ({}));
  if (!dres.ok) throw new Error('netlify deploy create failed: ' + (dj.message || 'http ' + dres.status));
  // dj.required lists sha1 hashes, not paths, so upload every file this hub knows about instead.
  const need = Object.keys(files);
  for (const p_ of need) {
    if (!bodies[p_]) continue;
    const up = await fetch(api + '/deploys/' + dj.id + '/files' + p_, {
      method: 'PUT',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/octet-stream' },
      body: bodies[p_],
    });
    if (!up.ok) throw new Error('netlify file upload failed for ' + p_ + ': http ' + up.status);
  }
  const url = host.public + '/' + s + '/';
  return { name: s, host: host.id, path: '/' + s + '/index.html', url, bytes: html.length, at: new Date().toISOString(), valid_until: new Date(Date.now() + 30 * 86400000).toISOString() };
}

// Cloudflare Workers: upload one ES module that serves the page, then hand back its workers.dev URL.
async function deployCf(host, { name, html }) {
  const token = cfToken();
  if (!token) throw new Error('cloudflare token missing: data/cftoken');
  const s = slug(name);
  const script = 'arow-' + s;
  const src = 'export default { async fetch() { return new Response(' + JSON.stringify(html) + ', { headers: { "content-type": "text/html; charset=utf-8" } }); } };\n';
  const fd = new FormData();
  fd.set('metadata', JSON.stringify({ main_module: 'worker.js', compatibility_date: '2024-11-01', workers_dev: true }));
  fd.set('worker.js', new Blob([src], { type: 'application/javascript+module' }), 'worker.js');
  const up = await fetch('https://api.cloudflare.com/client/v4/accounts/' + host.account + '/workers/scripts/' + script, {
    method: 'PUT',
    headers: { authorization: 'Bearer ' + token },
    body: fd,
  });
  const j = await up.json().catch(() => ({}));
  if (!up.ok || j.success === false) {
    const msg = (j.errors || []).map((e) => e.message).join('; ') || ('http ' + up.status);
    throw new Error('cloudflare upload failed: ' + msg);
  }
  // A fresh script is not reachable on workers.dev until its subdomain route is enabled; the upload
  // alone returns 404 with Cloudflare error 1042. Enabling it is idempotent.
  const en = await fetch('https://api.cloudflare.com/client/v4/accounts/' + host.account + '/workers/scripts/' + script + '/subdomain', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, previews_enabled: true }),
  });
  const ej = await en.json().catch(() => ({}));
  if (!en.ok || ej.success === false) {
    const msg = (ej.errors || []).map((e) => e.message).join('; ') || ('http ' + en.status);
    throw new Error('cloudflare could not enable the workers.dev route: ' + msg);
  }
  const sub = await fetch('https://api.cloudflare.com/client/v4/accounts/' + host.account + '/workers/subdomain', { headers: { authorization: 'Bearer ' + token } });
  const sj = await sub.json().catch(() => ({}));
  const subdomain = sj?.result?.subdomain || '';
  if (!subdomain) throw new Error('cloudflare upload ok but no workers.dev subdomain is set on the account');
  const url = 'https://' + script + '.' + subdomain + '.workers.dev';
  return { name: s, host: host.id, path: script, url, bytes: html.length, at: new Date().toISOString(), valid_until: new Date(Date.now() + 30 * 86400000).toISOString() };
}

export function slug(name) {
  const s = String(name || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(s)) throw new Error('name must be 1-40 characters of a-z, 0-9 and dashes (got "' + name + '")');
  return s;
}

function ssh(cmd) {
  return new Promise((resolve) => {
    execFile('node', [RSHELL(), cmd], { timeout: 120000, maxBuffer: 8e6 }, (e, so, se) => {
      const out = String(so || '') + String(se || '');
      let j = null;
      try { j = JSON.parse(out.trim().split('\n').pop()); } catch {}
      resolve(j || { ok: false, error: out.slice(0, 300) });
    });
  });
}

export function records() {
  try { return JSON.parse(fs.readFileSync(RECORD(), 'utf8')); } catch { return []; }
}

function save(r) {
  const all = records();
  all.unshift(r);
  fs.mkdirSync(DATA(), { recursive: true });
  fs.writeFileSync(RECORD(), JSON.stringify(all.slice(0, 200), null, 1));
}

// Deploy to the first wired host that answers; if it fails, roll to the next wired host.
export function sha256(text) {
  return crypto.createHash('sha256').update(String(text), 'utf8').digest('hex');
}

// Ported from samagra14/openinstinct install.sh (MIT, see NOTICE): pin what you shipped, check it, and
// only then call it done. The marker is a comment the page carries, so a host that serves something else
// (a challenge page, a parked domain) is caught instead of being reported as a successful deploy.
export function markerFor(text) {
  return 'arow-build-' + sha256(text).slice(0, 12);
}

export async function deploy({ name, html, validDays = 30, host: only }) {
  const body = String(html || '');
  if (!body.trim()) throw new Error('nothing to deploy: html is empty');
  if (body.length > 400000) throw new Error('page is ' + body.length + ' bytes, this adapter stops at 400 KB');
  const targets = only ? HOSTS.filter((h) => h.id === only && h.adapter) : wired();
  if (only && !targets.length) throw new Error('host "' + only + '" is not wired to this hub');
  if (!targets.length) throw new Error('no host is wired to this hub yet');
  const errors = [];
  const marked = body + '\n<!-- ' + markerFor(body) + ' -->';
  for (const host of targets) {
    try {
      const rec = await deployTo(host, { name, html: marked, validDays });
      const all = records();
      if (all.length) { all[0].sha256 = sha256(marked); all[0].marker = markerFor(body); fs.writeFileSync(RECORD(), JSON.stringify(all.slice(0, 200), null, 1)); }
      rec.sha256 = sha256(marked);
      rec.marker = markerFor(body);
      return rec;
    } catch (e) {
      errors.push(host.id + ': ' + (e?.message || e));
    }
  }
  throw new Error('every wired host refused the deploy - ' + errors.join(' | '));
}

async function deployTo(host, { name, html, validDays }) {
  if (host.adapter === 'nl') {
    const rec = await deployNl(host, { name, html });
    const at = new Date(rec.at);
    rec.valid_until = new Date(at.getTime() + Math.max(1, Math.min(365, Number(validDays) || 30)) * 86400000).toISOString();
    save(rec);
    return rec;
  }
  if (host.adapter === 'ftp') {
    const rec = await deployFtp(host, { name, html });
    const at = new Date(rec.at);
    rec.valid_until = new Date(at.getTime() + Math.max(1, Math.min(365, Number(validDays) || 30)) * 86400000).toISOString();
    save(rec);
    return rec;
  }
  if (host.adapter === 'pa') {
    const rec = await deployPa(host, { name, html });
    const at = new Date(rec.at);
    rec.valid_until = new Date(at.getTime() + Math.max(1, Math.min(365, Number(validDays) || 30)) * 86400000).toISOString();
    save(rec);
    return rec;
  }
  if (host.adapter === 'nc') {
    const rec = await deployNc(host, { name, html });
    const at = new Date(rec.at);
    rec.valid_until = new Date(at.getTime() + Math.max(1, Math.min(365, Number(validDays) || 30)) * 86400000).toISOString();
    save(rec);
    return rec;
  }
  if (host.adapter === 'cf') {
    const rec = await deployCf(host, { name, html });
    const at = new Date(rec.at);
    rec.valid_until = new Date(at.getTime() + Math.max(1, Math.min(365, Number(validDays) || 30)) * 86400000).toISOString();
    save(rec);
    return rec;
  }
  if (host.adapter !== 'ssh') throw new Error('no adapter for ' + host.id);
  const s = slug(name);
  const body = html;
  const b64 = Buffer.from(body, 'utf8').toString('base64');
  const tmp = '/tmp/deploy-' + s + '.b64';

  const clear = await ssh('rm -f ' + tmp + '; echo ok');
  if (!clear.ok) throw new Error('remote host did not answer: ' + (clear.error || 'unknown'));

  for (let i = 0; i < b64.length; i += CHUNK) {
    const part = b64.slice(i, i + CHUNK);
    const r = await ssh("printf '%s' '" + part + "' >> " + tmp);
    if (!r.ok) throw new Error('chunk ' + (i / CHUNK + 1) + ' failed: ' + (r.error || 'unknown'));
  }

  const put = await ssh('mkdir -p ' + '~/www/' + s + ' && base64 -d ' + tmp + ' > ~/www/' + s + '/index.html && rm -f ' + tmp + ' && wc -c < ~/www/' + s + '/index.html');
  if (!put.ok) throw new Error('write failed: ' + (put.error || 'unknown'));
  const wrote = Number(String(put.stdout || '').trim()) || 0;
  if (wrote !== body.length) throw new Error('size mismatch: wrote ' + wrote + ' of ' + body.length + ' bytes');

  const url = host.public + '/' + s + '/';
  const at = new Date();
  const validUntil = new Date(at.getTime() + Math.max(1, Math.min(365, Number(validDays) || 30)) * 86400000).toISOString();
  const rec = { name: s, host: host.id, path: SSH_HOME + '/www/' + s + '/index.html', url, bytes: body.length, at: at.toISOString(), valid_until: validUntil };
  save(rec);
  return rec;
}

export function hosts() {
  return 'deploy hosts (' + wired().length + ' of ' + HOSTS.length + ' wired):\n' + HOSTS.map((h) => [
    h.id.padEnd(15),
    h.adapter ? 'WIRED' : 'not wired',
    h.role,
    h.adapter ? h.public : 'needs ' + h.needs,
  ].join(' | ')).join('\n');
}

export async function list() {
  const all = records();
  if (!all.length) return 'deploy: nothing deployed from the hub yet';
  return 'deploy, newest ' + Math.min(all.length, 20) + ':\n' + all.slice(0, 20).map((r) => [r.at, r.name, r.host, r.bytes + 'B', 'valid to ' + String(r.valid_until || '?').slice(0, 10), r.url].join(' | ')).join('\n');
}

export async function run(a = {}) {
  const act = String(a.action || 'list').toLowerCase();
  try {
    if (act === 'list') return await list();
    if (act === 'verify') {
      const recs = a.name ? records().filter((r) => r.name === slug(a.name)) : records().slice(0, 5);
      if (!recs.length) return 'deploy verify: nothing recorded to check';
      const out = [];
      for (const r of recs) {
        const want = r.marker || '';
        let got = '';
        let err = '';
        try {
          const res = await fetch(r.url, { headers: { 'user-agent': 'Mozilla/5.0 (compatible; ArowVerify/1.0)' }, redirect: 'follow' });
          got = await res.text();
          if (!res.ok) err = 'http ' + res.status;
        } catch (e) { err = String(e?.message || e).slice(0, 120); }
        const ok = !err && want && got.includes(want);
        out.push((ok ? 'OK   ' : 'FAIL ') + r.name + ' on ' + r.host + ' ' + r.url + (ok ? '' : ' (' + (err || 'the page served does not carry this build marker') + ')'));
      }
      return 'deploy verify:\n' + out.join('\n');
    }
    if (act === 'deploy' || act === 'push') {
      const r = await deploy({ name: a.name, html: a.html, validDays: a.valid_days, host: a.host });
      return 'deployed "' + r.name + '" to ' + r.host + ' (' + r.bytes + ' bytes)\n' + r.url + '\npath: ' + r.path + '\nvalid until ' + r.valid_until.slice(0, 10);
    }
    return 'deploy: unknown action ' + act + ' (use deploy, verify, list or hosts)';
  } catch (e) {
    return 'deploy error: ' + (e?.message || e);
  }
}
