// Search the work dir: find files by name pattern, or find a pattern inside files, with line numbers.
//
// Arow could list a directory and shell out to grep, and shell quoting is exactly where a run goes
// wrong ("grep: unmatched '"). This is the search the model reaches for most, done in-process.
// Adapted from an MIT-licensed agent design; the copyright and permission text is kept in
// THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';
import path from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', '.cache', '.next', 'dist', 'build', 'coverage', '.venv', 'venv', '__pycache__']);
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LINES = 200;
const MAX_CHARS = 40000;

// Glob to regex: ** crosses directories, * does not, ? is one character, {a,b} is a choice.
export function globToRegex(glob) {
  let s = String(glob || '').trim();
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '*') {
      if (s[i + 1] === '*') { out += '.*'; i++; if (s[i + 1] === '/') i++; } else out += '[^/]*';
    } else if (c === '?') out += '[^/]';
    else if (c === '{') { const close = s.indexOf('}', i); if (close > i) { out += '(' + s.slice(i + 1, close).split(',').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')'; i = close; } else out += '\\{'; }
    else out += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + out + '$');
}

function walk(root, dir, depth, acc, cap) {
  if (acc.length >= cap || depth > 12) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (acc.length >= cap) return;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(root, full, depth + 1, acc, cap); continue; }
    if (!e.isFile()) continue;
    acc.push(path.relative(root, full).split(path.sep).join('/'));
  }
}

const looksBinary = (buf) => { const n = Math.min(buf.length, 4096); for (let i = 0; i < n; i++) if (buf[i] === 0) return true; return false; };

export function searchFiles(root, args = {}) {
  const pattern = args.pattern ?? args.query ?? '';
  const glob = args.glob ?? args.include ?? '';
  const sub = String(args.path || '.');
  const cap = Math.max(1, Math.min(Number(args.max_results) || 200, 500));
  const base = path.resolve(root, sub);
  if (!base.startsWith(path.resolve(root))) return 'error: path must stay inside the work dir';
  if (!fs.existsSync(base)) return 'error: no such path: ' + sub;
  const re = glob ? globToRegex(glob) : null;

  // file mode: no content pattern, just names
  if (!pattern) {
    const acc = [];
    const st = fs.statSync(base);
    if (st.isFile()) acc.push(path.relative(root, base).split(path.sep).join('/'));
    else walk(root, base, 0, acc, 2000);
    const hits = acc.filter((f) => (re ? re.test(f) || re.test(path.basename(f)) : true)).slice(0, cap);
    if (!hits.length) return 'no files matched' + (glob ? ' ' + glob : '') + ' under ' + sub;
    return hits.join('\n') + (acc.length > hits.length ? '\n... ' + (acc.length - hits.length) + ' more not shown' : '');
  }

  // content mode
  let rx;
  try { rx = new RegExp(pattern, args.ignore_case ? 'i' : ''); }
  catch { rx = new RegExp(String(pattern).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), args.ignore_case ? 'i' : ''); } // a bad regex is treated as text
  const files = [];
  const st = fs.statSync(base);
  if (st.isFile()) files.push(path.relative(root, base).split(path.sep).join('/'));
  else { const acc = []; walk(root, base, 0, acc, 5000); for (const f of acc) if (!re || re.test(f) || re.test(path.basename(f))) files.push(f); }
  const out = []; let chars = 0; let scanned = 0;
  for (const rel of files) {
    if (out.length >= cap || chars >= MAX_CHARS) break;
    const full = path.join(root, rel);
    let buf;
    try { const s = fs.statSync(full); if (s.size > MAX_FILE_BYTES) continue; buf = fs.readFileSync(full); } catch { continue; }
    if (looksBinary(buf)) continue;
    scanned++;
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].length > 400) { /* long line: still search it, just show less */ }
      if (!rx.test(lines[i])) continue;
      const line = rel + ':' + (i + 1) + ': ' + lines[i].trim().slice(0, 240);
      out.push(line); chars += line.length + 1;
      if (out.length >= cap || chars >= MAX_CHARS) break;
    }
  }
  if (!out.length) return 'no match for ' + JSON.stringify(pattern) + (glob ? ' in ' + glob : '') + ' under ' + sub + ' (' + scanned + ' files searched)';
  return out.join('\n') + (out.length >= cap ? '\n... stopped at ' + cap + ' matches; narrow the pattern or pass a glob' : '');
}

export const TOOLS_SEARCH = [
  {
    type: 'function',
    function: {
      name: 'search_files',
      description: 'Find files, or find text inside files, under the work dir. Give pattern to search content (a regular expression, or plain text), or only glob to list matching files such as "**/*.js". Returns path:line: text. Use this instead of grep through run_shell.',
      parameters: {
        type: 'object',
        properties: {
          pattern: { type: 'string', description: 'Text or regular expression to find inside files' },
          glob: { type: 'string', description: 'Limit to files matching this glob, e.g. **/*.js or src/*.ts' },
          path: { type: 'string', description: 'Directory or file to search, default the work dir' },
          ignore_case: { type: 'boolean', description: 'Case-insensitive search' },
          max_results: { type: 'integer', description: 'Maximum matches, default 200' },
        },
        required: [],
      },
    },
  },
];
export const SEARCH_TOOL_NAMES = new Set(['search_files']);
