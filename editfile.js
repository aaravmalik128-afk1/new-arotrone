// Span editing: change part of a file instead of rewriting the whole thing.
//
// Arow could only write_file a whole file, so changing one line meant re-emitting the file (tokens)
// and risking silent loss of everything the model did not reproduce exactly. This adds a patch that
// matches an old span and replaces it, tolerating indentation and trailing-whitespace drift the way a
// model's copy of a file usually drifts. Contract adapted from an MIT-licensed agent design; the
// copyright and permission text is kept in THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';
import path from 'node:path';

const trimLines = (s) => s.replace(/\r\n/g, '\n').split('\n').map((l) => l.trim());

// ---- read-before-write ----
// A patch is only safe on text the model has actually seen this turn. One turn = one runAgent or
// converse_ call: opening a turn clears the log, reading a file fills it, and a patch whose path is
// not in it (or whose file changed since the read) is refused.
let turn = 0;
const reads = new Map(); // absolute path -> { mtimeMs, at }
export function beginTurn() { turn += 1; reads.clear(); return turn; }
export const currentTurn = () => turn;
export function noteRead(fullPath, mtimeMs) { try { reads.set(path.resolve(fullPath), { mtimeMs, at: Date.now(), turn }); } catch {} }
export function readRecord(fullPath) { return reads.get(path.resolve(fullPath)) || null; }

// Find the span to replace. Exact match first; then a line-wise match that ignores indentation and
// trailing spaces. Returns {start, end, mode} or {error, suggestions}.
function findSpan(text, oldStr) {
  if (!oldStr) return { error: 'old_string is empty: give the exact text to replace' };
  const i = text.indexOf(oldStr);
  if (i >= 0) {
    // count every occurrence (and its line) so an ambiguous refusal can say how many it found
    const lines = []; let at = i;
    while (at >= 0 && lines.length < 50) { lines.push(text.slice(0, at).split('\n').length); at = text.indexOf(oldStr, at + oldStr.length); }
    return { start: i, end: i + oldStr.length, mode: 'exact', again: lines.length > 1, count: lines.length, lines };
  }
  // line-wise fuzzy: compare trimmed lines, keep the file's own text for the span
  const fileLines = text.split('\n');
  const want = trimLines(oldStr);
  while (want.length && want[want.length - 1] === '') want.pop();
  if (!want.length) return { error: 'old_string is empty: give the exact text to replace' };
  const hits = [];
  for (let s = 0; s + want.length <= fileLines.length; s++) {
    let all = true;
    for (let k = 0; k < want.length; k++) if (fileLines[s + k].trim() !== want[k]) { all = false; break; }
    if (all) hits.push(s);
  }
  if (hits.length === 1) {
    const s = hits[0];
    let start = 0; for (let k = 0; k < s; k++) start += fileLines[k].length + 1;
    let end = start; for (let k = 0; k < want.length; k++) end += fileLines[s + k].length + 1;
    const indent = (fileLines[s].match(/^[ \t]*/) || [''])[0];
    return { start, end: Math.min(end - 1, text.length), mode: 'fuzzy', again: false, indent };
  }
  if (hits.length > 1) return { error: 'old_string matches ' + hits.length + ' places (lines ' + hits.map((h) => h + 1).join(', ') + '); include more surrounding lines so it is unique', again: true };
  // nothing matched: show the closest lines so the model can correct itself instead of guessing
  const first = (want[0] || '').trim();
  const common = (a, b) => { let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++; return i; };
  const near = fileLines
    .map((l, n) => ({ n: n + 1, l: l.trim(), c: common(l.trim(), first) }))
    .filter((x) => x.c >= 4 && x.l)
    .sort((a, b) => b.c - a.c)
    .slice(0, 3)
    .sort((a, b) => a.n - b.n)
    .map((x) => x.n + ': ' + x.l.slice(0, 120));
  return { error: 'old_string not found in the file', suggestions: near.join('\n') || '(no similar line)' };
}

// Apply the patch to a string. Pure: no fs, so it can be tested directly.
export function applyPatch(text, oldStr, newStr, opts = {}) {
  if (typeof text !== 'string') return { ok: false, error: 'no file text' };
  if (typeof newStr !== 'string') return { ok: false, error: 'new_string must be a string (use "" to delete)' };
  const span = findSpan(text, oldStr);
  if (span.error) return { ok: false, error: span.error, suggestions: span.suggestions || '' };
  if (span.again && !opts.replaceAll) {
    return { ok: false, error: 'old_string matches ' + (span.count || 'more than one') + ' places' + (span.lines ? ' (lines ' + span.lines.join(', ') + ')' : '') + '; include more surrounding lines so it is unique, or pass replace_all: true to change every occurrence' };
  }
  if (span.mode === 'fuzzy') {
    // keep the file's own indentation for the replacement's first line
    const indent = span.indent || '';
    const lines = newStr.split('\n');
    if (indent) {
      // the matched block in the file is indented and the model's text was flat: lift the whole
      // replacement by the same indent so the block keeps its shape
      for (let k = 0; k < lines.length; k++) if (lines[k] && !/^[ \t]/.test(lines[k])) lines[k] = indent + lines[k];
    }
    newStr = lines.join('\n');
  }
  if (opts.replaceAll) {
    // exact text: replace every occurrence in one pass
    const exact = text.split(oldStr).length - 1;
    if (exact > 0) return { ok: true, text: text.split(oldStr).join(newStr), count: exact, mode: 'exact' };
    // whitespace-drifted text: take one matched span at a time
    let out = ''; let rest = text; let count = 0;
    for (let guard = 0; guard < 200; guard++) {
      const sp = findSpan(rest, oldStr);
      if (sp.error) break;
      out += rest.slice(0, sp.start) + newStr;
      rest = rest.slice(sp.end);
      count++;
    }
    if (!count) return { ok: false, error: 'old_string not found in the file', suggestions: span.suggestions || '' };
    return { ok: true, text: out + rest, count, mode: 'fuzzy' };
  }
  const next = text.slice(0, span.start) + newStr + text.slice(span.end);
  return { ok: true, text: next, count: 1, mode: span.mode };
}

// File-level patch used by the tool: reads, applies, writes only when the result is sane.
export function patchFile(root, args = {}) {
  const rel = String(args.path || '').trim();
  if (!rel) return 'error: path is required';
  const oldStr = args.old_string ?? args.old ?? args.find;
  const newStr = args.new_string ?? args.new ?? args.replace;
  if (typeof oldStr !== 'string') return 'error: old_string is required (the exact text to replace)';
  if (typeof newStr !== 'string') return 'error: new_string is required (use "" to delete the span)';
  const full = path.resolve(root, rel);
  if (!full.startsWith(path.resolve(root))) return 'error: path must stay inside the work dir';
  let text; let st;
  try { text = fs.readFileSync(full, 'utf8'); st = fs.statSync(full); } catch (e) { return 'error: cannot read ' + rel + ' (' + String(e.code || e.message) + '). Read the file first; patch only edits an existing file.'; }
  // Read-before-write: no patching text this turn never saw, and no patching a file that moved under us.
  const rec = readRecord(full);
  if (!rec || rec.turn !== turn) return 'error: read ' + rel + ' with read_file in this turn before patching it, so the old_string comes from the real file';
  if (Math.abs((rec.mtimeMs || 0) - st.mtimeMs) > 0.5) return 'error: ' + rel + ' changed on disk since you read it; read it again, then patch';
  const r = applyPatch(text, oldStr, newStr, { replaceAll: !!args.replace_all });
  if (!r.ok) return 'error: ' + r.error + (r.suggestions ? '\nclosest lines:\n' + r.suggestions : '');
  if (r.text === text) return 'nothing changed: the file already contains that text';
  try { fs.writeFileSync(full, r.text); } catch (e) { return 'error: could not write ' + rel + ' (' + String(e.code || e.message) + ')'; }
  const before = text.split('\n').length; const after = r.text.split('\n').length;
  return 'patched ' + rel + ' (' + r.count + ' ' + (r.count === 1 ? 'place' : 'places') + ', ' + r.mode + ' match, ' + before + ' -> ' + after + ' lines)';
}

export const TOOLS_PATCH = [
  {
    type: 'function',
    function: {
      name: 'patch',
      description: 'Change part of an existing file: give the exact old text and its replacement. Indentation and trailing-space drift is tolerated, and the rest of the file is left alone. Use this instead of write_file when you are changing a few lines of a file you already read. old_string must be unique in the file unless replace_all is true.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path inside the work dir' },
          old_string: { type: 'string', description: 'The exact text to replace, copied from the file' },
          new_string: { type: 'string', description: 'The replacement text; "" deletes the span' },
          replace_all: { type: 'boolean', description: 'Replace every occurrence (default false)' },
        },
        required: ['path', 'old_string', 'new_string'],
      },
    },
  },
];
export const PATCH_TOOL_NAMES = new Set(['patch']);
