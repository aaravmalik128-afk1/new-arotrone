// Tool arguments: repair what the model emitted, then name what is still wrong.
//
// Models emit arguments that are almost right: a number as a string, a boolean as "true", an object
// passed as JSON text, a single value where a list belongs, JSON wrapped in a code fence, or a
// plausible but wrong key name. Today Arow let those reach the tool and the tool failed somewhere
// confusing. This module repairs the shape against the tool's own schema and, when it cannot, says
// which argument is wrong and what the tool accepts. Adapted from an MIT-licensed agent design; the
// copyright and permission text is kept in THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';
import path from 'node:path';

let specs = new Map();
export function setToolSpecs(list = []) {
  specs = new Map();
  for (const t of list) { const f = t?.function; if (f?.name) specs.set(f.name, f); }
  return specs.size;
}
export const knownTool = (name) => specs.get(name) || null;

const fence = (s) => s.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');

// Parse the argument string, repairing the shapes models actually produce.
export function parseArgs(raw) {
  if (raw == null) return { ok: true, value: {} };
  if (typeof raw === 'object') return { ok: true, value: raw };
  const s0 = String(raw).trim();
  if (!s0) return { ok: true, value: {} };
  try { const v = JSON.parse(s0); return { ok: true, value: v && typeof v === 'object' ? v : {} }; } catch {}
  let s = fence(s0);
  try { const v = JSON.parse(s); return { ok: true, value: v && typeof v === 'object' ? v : {}, repaired: true }; } catch {}
  // trailing commas before a closing brace or bracket
  const noTrailing = s.replace(/,\s*([}\]])/g, '$1');
  try { const v = JSON.parse(noTrailing); return { ok: true, value: v && typeof v === 'object' ? v : {}, repaired: true }; } catch {}
  // single-quoted keys and values, only when the text has no double quotes at all
  if (!s.includes('"')) {
    const dq = noTrailing.replace(/'([^'\\]*)'/g, '"$1"');
    try { const v = JSON.parse(dq); return { ok: true, value: v && typeof v === 'object' ? v : {}, repaired: true }; } catch {}
  }
  return { ok: false, error: 'the arguments were not valid JSON (' + s0.slice(0, 60).replace(/\s+/g, ' ') + ')' };
}

const typeOf = (v) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v);

function coerceOne(value, schema) {
  if (!schema || typeof schema !== 'object') return { value };
  const t = schema.type;
  if (t === 'string') {
    if (typeof value === 'string') return { value };
    if (typeof value === 'number' || typeof value === 'boolean') return { value: String(value), note: 'number/boolean -> string' };
    if (Array.isArray(value) || (value && typeof value === 'object')) return { value: JSON.stringify(value), note: 'object -> json string' };
    return { value };
  }
  if (t === 'integer' || t === 'number') {
    if (typeof value === 'number') {
      if (t === 'integer' && !Number.isInteger(value)) return { error: 'expected a whole number, got ' + value };
      return { value };
    }
    if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) {
      const n = Number(value);
      if (t === 'integer' && !Number.isInteger(n)) return { error: 'expected a whole number, got "' + value + '"' };
      return { value: n, note: 'string -> number' };
    }
    return { error: 'expected a number, got ' + JSON.stringify(value).slice(0, 40) };
  }
  if (t === 'boolean') {
    if (typeof value === 'boolean') return { value };
    const s = String(value).trim().toLowerCase();
    if (['true', 'yes', '1'].includes(s)) return { value: true, note: 'string -> boolean' };
    if (['false', 'no', '0'].includes(s)) return { value: false, note: 'string -> boolean' };
    return { error: 'expected true or false, got ' + JSON.stringify(value).slice(0, 40) };
  }
  if (t === 'object') {
    if (value && typeof value === 'object' && !Array.isArray(value)) return { value };
    if (typeof value === 'string') { const p = parseArgs(value); if (p.ok && p.value && typeof p.value === 'object') return { value: p.value, note: 'json string -> object' }; }
    return { error: 'expected an object, got ' + typeOf(value) };
  }
  if (t === 'array') {
    if (Array.isArray(value)) return { value };
    if (value === null || value === undefined) return { value: [] };
    if (typeof value === 'string') { const p = parseArgs(value); if (p.ok && Array.isArray(p.value)) return { value: p.value, note: 'json string -> array' }; }
    // a single value where a list belongs: wrap it, unless it is clearly a comma list of strings
    if (typeof value === 'string' && value.includes(',')) return { value: value.split(',').map((x) => x.trim()).filter(Boolean), note: 'comma list -> array' };
    return { value: [value], note: 'single value -> array' };
  }
  return { value };
}

// prepareArgs(name, raw) -> {args, error, notes}
// Never throws: a bad argument set becomes a message the model can act on.
export function prepareArgs(name, raw) {
  const parsed = parseArgs(raw);
  if (!parsed.ok) return { args: {}, error: parsed.error + '. Send a JSON object of arguments.' };
  let args = parsed.value;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { args: {}, error: 'the arguments must be a JSON object' };
  const spec = specs.get(name);
  if (!spec) return { args, notes: [] }; // an unknown tool is the dispatcher's problem, not ours
  const props = spec.parameters?.properties || {};
  const hasProps = Object.keys(props).length > 0;
  const notes = [];
  // 1. argument names
  if (hasProps) {
    const unknown = Object.keys(args).filter((k) => !(k in props));
    if (unknown.length) {
      const allowed = Object.keys(props).slice(0, 12).join(', ');
      return { args, error: 'unknown argument' + (unknown.length > 1 ? 's' : '') + ' ' + unknown.map((u) => '"' + u + '"').join(', ') + ' for ' + name + '. It accepts: ' + allowed + (Object.keys(props).length > 12 ? ', ...' : '') };
    }
  }
  // 2. required arguments
  const required = Array.isArray(spec.parameters?.required) ? spec.parameters.required : [];
  const missing = required.filter((k) => args[k] === undefined || args[k] === null || args[k] === '');
  if (missing.length) return { args, error: name + ' needs ' + missing.map((m) => '"' + m + '"').join(', ') + (Object.keys(props).length ? '. It accepts: ' + Object.keys(props).join(', ') : '') };
  // 3. values
  for (const [k, v] of Object.entries(args)) {
    const r = coerceOne(v, props[k]);
    if (r.error) return { args, error: 'argument "' + k + '" for ' + name + ': ' + r.error };
    if (r.note) { args[k] = r.value; notes.push(k + ': ' + r.note); }
    else if (r.value !== v) args[k] = r.value;
  }
  if (parsed.repaired) notes.push('arguments repaired to valid JSON');
  return { args, notes };
}

// ---- persistence and the visible surface ----
// A tiny read-only tool so the model can check what a tool expects before calling it, instead of
// guessing an argument name. It reads the same specs the dispatcher uses.
export const TOOLS_ARGS = [
  {
    type: 'function',
    function: {
      name: 'tool_help',
      description: 'Show the exact arguments a tool accepts, with types and which are required. Use it when a tool call failed on its arguments instead of guessing again.',
      parameters: { type: 'object', properties: { tool: { type: 'string', description: 'Tool name, e.g. patch. Leave empty to list every tool name.' } }, required: [] },
    },
  },
];
export const ARGS_TOOL_NAMES = new Set(['tool_help']);

export function argsTool(args = {}) {
  const want = String(args.tool || '').trim();
  if (!want) return [...specs.keys()].sort().join(', ');
  const spec = specs.get(want);
  if (!spec) return 'error: no tool named ' + want + '. Known tools: ' + [...specs.keys()].sort().join(', ');
  const props = spec.parameters?.properties || {};
  const required = new Set(Array.isArray(spec.parameters?.required) ? spec.parameters.required : []);
  const lines = Object.entries(props).map(([k, v]) => '- ' + k + ' (' + (v.type || 'any') + (required.has(k) ? ', required' : '') + ')' + (v.description ? ': ' + String(v.description).slice(0, 160) : ''));
  return want + ': ' + String(spec.description || '').slice(0, 300) + '\n' + (lines.length ? lines.join('\n') : '(no arguments)');
}
