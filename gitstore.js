// Durable store for the hub's own files, kept in the private hub-memory repo.
// Uses git over HTTPS instead of the GitHub contents API: the API has a per-token rate limit
// that was silently breaking every save (403 rate limit), while git push is not part of it.
import { execFile } from 'node:child_process'; import fs from 'node:fs'; import path from 'node:path';
const REPO = 'example-org/hub-memory';
const DATA = () => process.env.HUB_DATA || '/home/container/data';
const DIR = () => path.join(DATA(), 'hubmem');
const pat = () => globalThis.__HUBPAT || '';
// The token never goes into the remote URL: that writes it into hubmem/.git/config in plain text, where
// any later reader of the data dir can pick it up. Instead git asks a credential helper that reads the
// token from the environment of the one command that needs it.
const url = () => `https://github.com/${REPO}.git`;
const helper = () => ['-c', 'credential.helper=!f() { echo username=x-access-token; echo password="$HUB_GIT_PAT"; }; f'];
const run1 = (args, timeout = 60000) => new Promise((res, rej) => {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', HUB_GIT_PAT: pat() };
  execFile('git', args, { timeout, env }, (e, so, se) => (e ? rej(new Error(String(se || e.message).replace(/\s+/g, ' ').slice(0, 200))) : res(String(so).trim())));
});
// Network commands get the credential helper; local ones never need it.
const net = (args, timeout) => run1([...helper(), ...args], timeout);
const git = (args, timeout) => run1(['-C', DIR(), ...args], timeout);
const gitNet = (args, timeout) => run1(['-C', DIR(), ...helper(), ...args], timeout);
let q = Promise.resolve();
const run = (fn) => { const p = q.then(fn, fn); q = p.catch(() => {}); return p; };
async function ensure() {
  if (!pat()) throw new Error('no git token');
  const d = DIR();
  if (!fs.existsSync(path.join(d, '.git'))) {
    fs.mkdirSync(path.dirname(d), { recursive: true });
    await net(['clone', '--depth', '1', url(), d]);
  }
  await git(['remote', 'set-url', 'origin', url()]);
  // a config written by an older build still holds the token in the URL: rewrite it once, quietly
  try { const cfg = path.join(d, '.git', 'config'); const txt = fs.readFileSync(cfg, 'utf8'); if (/x-access-token:[^@]+@/.test(txt)) fs.writeFileSync(cfg, txt.replace(/https:\/\/x-access-token:[^@]+@/g, 'https://')); } catch {}
  await git(['config', 'user.email', 'hub@local']);
  await git(['config', 'user.name', 'aihub']);
}
async function syncDown() {
  try {
    await gitNet(['fetch', 'origin', 'main', '--depth', '1'], 40000);
    const dirty = (await git(['status', '--porcelain'])).length > 0;
    if (dirty) await git(['stash', '--include-untracked']);
    await git(['reset', '--hard', 'origin/main']);
    if (dirty) await git(['stash', 'pop']).catch(() => {});
  } catch (e) { console.log('gitstore sync err', String(e.message).slice(0, 120)); }
}
export function read(name) {
  return run(async () => {
    await ensure(); await syncDown();
    const f = path.join(DIR(), name);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  });
}
export function write(files, msg = 'update') {
  return run(async () => {
    await ensure(); await syncDown();
    for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(DIR(), n), c);
    await git(['add', '-A']);
    if (!(await git(['status', '--porcelain'])).length) return true;
    await git(['commit', '-m', msg], 40000);
    await gitNet(['push', 'origin', 'HEAD:main'], 60000);
    return true;
  });
}
