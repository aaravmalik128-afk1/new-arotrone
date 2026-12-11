// Language servers. A real LSP server speaks JSON-RPC over stdio and needs a machine with the server
// installed; this container has none, so the client runs on the alwaysdata host (where pylsp is
// installed) and the hub ships it there. Only servers on this list can be started: the name from the
// model never becomes a shell word.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RSH = process.env.HUB_RSHELL || '/home/container/data/rshell.mjs';
const CLIENT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'lspclient.mjs');

// id, the command that starts it, the language it serves, and how to install it on the host.
export const SERVERS = [
  { id: 'pylsp', cmd: 'pylsp', language: 'python', ext: '.py', install: 'python3 -m pip install --user python-lsp-server' },
  { id: 'pyright', cmd: 'pyright-langserver --stdio', language: 'python', ext: '.py', install: 'npm i -g pyright' },
  { id: 'tsserver', cmd: 'typescript-language-server --stdio', language: 'typescript', ext: '.ts', install: 'npm i -g typescript typescript-language-server' },
];

const b64 = (s) => Buffer.from(String(s), 'utf8').toString('base64');

// rshell wraps what the remote printed in its own JSON ({ok, code, stdout, stderr}). The answer we want
// is inside stdout, so unwrap first and only then parse the client's own JSON. Getting this wrong
// returned the wrapper instead of the diagnostics (a real turn caught it: "Cannot read properties of
// undefined (reading 'length')").
export function readResult(r) {
  const lines = String(r?.out || '').trim().split('\n');
  let wrapper = null;
  try { wrapper = JSON.parse(lines[lines.length - 1]); } catch {}
  const payload = wrapper && typeof wrapper.stdout === 'string' ? wrapper.stdout : String(r?.out || '');
  // The client prints its answer pretty-printed over several lines, so parse the whole payload first
  // and only fall back to the last line (the case where something else printed before it).
  const text = payload.trim();
  let j = null;
  try { j = JSON.parse(text); } catch {}
  if (!j) {
    // Anything printed before the answer (a server's own log line) is skipped by trying each "{"
    // as the start of the object.
    for (let i = text.indexOf('{'); i >= 0 && !j; i = text.indexOf('{', i + 1)) { try { j = JSON.parse(text.slice(i)); } catch {} }
  }
  if (!j || !Array.isArray(j.diagnostics)) return null;
  return j;
}

function once(cmd, ms) {
  return new Promise((res) => execFile('node', [RSH, cmd], { timeout: ms, maxBuffer: 8 << 20 }, (e, so, se) => res({ out: String(so || ''), err: String(se || ''), code: e?.code ?? 0 })));
}

// The SSH hop to the host sometimes drops the connection before the command runs (rshell answers
// {"ok":false,"error":"AggregateError"}); that is the transport, not the language server. One retry,
// then the real error.
async function rsh(cmd, ms = 120000) {
  const r = once(cmd, ms);
  const a = await r;
  if (/"ok"\s*:\s*false/.test(a.out)) { await new Promise((x) => setTimeout(x, 800)); return once(cmd, ms); }
  return a;
}

// Ask a language server for the diagnostics of one file. text wins; otherwise the file is read from
// the work dir and shipped. Returns the diagnostics the server actually published.
export async function diagnostics({ text = '', file = '', server = 'pylsp', workDir = process.env.HUB_WORK || '/home/container/work', timeoutMs = 90000 } = {}) {
  const s = SERVERS.find((x) => x.id === String(server || 'pylsp'));
  if (!s) throw new Error('unknown language server: ' + server + ' (have ' + SERVERS.map((x) => x.id).join(', ') + ')');
  let body = String(text || '');
  let name = String(file || ('probe' + s.ext)).replace(/^.*[\\/]/, '');
  if (!body) {
    if (!file) throw new Error('give text or a file');
    const full = path.resolve(workDir, String(file));
    if (!full.startsWith(path.resolve(workDir) + path.sep)) throw new Error('file must stay inside the work dir');
    if (!fs.existsSync(full)) throw new Error('no such file in the work dir: ' + file);
    body = fs.readFileSync(full, 'utf8');
    name = path.basename(full);
  }
  if (!/^[A-Za-z0-9._-]{1,60}$/.test(name)) throw new Error('bad file name');
  // Is that server actually installed on the host? Asking first turns "EPIPE" into a sentence he can act on.
  const have = await available();
  if (have[s.cmd.split(' ')[0]] === false) throw new Error(s.id + ' is not installed on the host; install it with: ' + s.install + ' (installed: ' + Object.entries(have).filter(([, v]) => v).map(([k]) => k).join(', ') + ')');
  const remote = '/tmp/lspcheck/' + name;
  const cmd = [
    'set -e',
    'mkdir -p /tmp/lspcheck',
    'export PATH=$HOME/.local/bin:$PATH',
    `echo ${b64(fs.readFileSync(CLIENT, 'utf8'))} | base64 -d > /tmp/lspclient.mjs`,
    `echo ${b64(body)} | base64 -d > ${remote}`,
    `cd /tmp/lspcheck && node /tmp/lspclient.mjs "${s.cmd}" ${remote}`,
  ].join('\n');
  const r = await rsh(cmd, timeoutMs);
  const j = readResult(r);
  if (!j) throw new Error('language server gave no answer: ' + (r.err || r.out).slice(0, 300));
  const out = { ...j, server_id: s.id };
  // An empty list from pylsp means "nothing to report" only when its linter is actually installed.
  // Without pyflakes it publishes zero diagnostics for every file, which would read as a clean bill.
  if (s.id === 'pylsp' && !out.diagnostics.length) {
    const chk = await rsh('export PATH=$HOME/.local/bin:$PATH; python3 -c "import pyflakes" >/dev/null 2>&1 && echo yes || echo no', 20000);
    out.linter_missing = !/yes/.test(chk.out);
  }
  return out;
}

// Which servers are actually installed on the host.
export async function available() {
  const cmd = ['export PATH=$HOME/.local/bin:$PATH', 'for c in pylsp pyright-langserver typescript-language-server; do printf "%s=" $c; command -v $c >/dev/null && echo yes || echo no; done', 'printf "pyflakes="; python3 -c "import pyflakes" >/dev/null 2>&1 && echo yes || echo no'].join('\n');
  const r = await rsh(cmd, 30000);
  const out = {};
  for (const line of r.out.split('\n')) { const [k, v] = line.trim().split('='); if (k) out[k] = v === 'yes'; }
  return out;
}
