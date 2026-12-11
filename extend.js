// Self-extension: tools and skills Arow writes for itself. Files live in the hub data dir, so they survive restarts.
import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url'; import { touchState } from './state.js';
import { listSkills as ownList, index as ownIndex, createSkill, readSkill as ownRead } from './skills.js';
const DATA = () => process.env.HUB_DATA || '/home/container/data';
export const PLUGDIR = () => path.join(DATA(), 'plugins');
export const SKILDIR = () => path.join(DATA(), 'skills');
const loaded = new Map(); // name -> {description, params, run, file}
const NAME = /^[a-z][a-z0-9_]{2,39}$/;
let builtins = new Set();

export function setBuiltins(names) { builtins = new Set(names); }
export const pluginNames = () => new Set(loaded.keys());
export const pluginTools = () => [...loaded.entries()].map(([name, v]) => ({ type: 'function', function: { name, description: v.description, parameters: v.params } }));
export async function loadPlugins() {
  const errs = [];
  try { fs.mkdirSync(PLUGDIR(), { recursive: true }); } catch {}
  loaded.clear();
  for (const f of fs.readdirSync(PLUGDIR()).filter((x) => x.endsWith('.mjs'))) {
    try {
      const m = await import(pathToFileURL(path.join(PLUGDIR(), f)).href + '?v=' + Date.now());
      const d = m.default || m; const name = String(d.name || f.replace(/\.mjs$/, ''));
      const run = typeof d === 'function' ? d : d.run;
      if (typeof run !== 'function') throw new Error('no run(args, ctx) exported');
      loaded.set(name, { description: String(d.description || '').slice(0, 400), params: d.params || { type: 'object', properties: {} }, run, file: f });
    } catch (e) { errs.push(f + ': ' + String(e.message).slice(0, 140)); }
  }
  return { count: loaded.size, errs };
}
export async function runPlugin(name, args, ctx) {
  const p = loaded.get(name); if (!p) return 'error: unknown plugin ' + name;
  try {
    const out = await p.run(args || {}, ctx || {});
    if (out === undefined || out === null) return 'error: the tool returned nothing. Fix it with add_tool (return a string, or make sure the function you pass is the run function).';
    return typeof out === 'string' ? out : String(JSON.stringify(out) ?? out).slice(0, 6000);
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 300); }
}
// Two layouts are readable: the skill library (skills.js: one directory per skill with
// SKILL.md plus references/) and the older flat <name>.md files written before it existed.
export function customSkills() {
  const out = ownList().map((s) => ({ name: s.name, text: ownRead(s.name) }));
  try { for (const f of fs.readdirSync(SKILDIR()).filter((x) => x.endsWith('.md'))) { const name = f.replace(/\.md$/, ''); if (!out.some((s) => s.name === name)) out.push({ name, text: fs.readFileSync(path.join(SKILDIR(), f), 'utf8') }); } } catch {}
  return out;
}
export const customSkillIndex = () => {
  const lib = ownIndex();
  let flat = [];
  try {
    const known = new Set(ownList().map((s) => s.name));
    flat = fs.readdirSync(SKILDIR()).filter((f) => f.endsWith('.md')).filter((f) => !known.has(f.replace(/\.md$/, ''))).map((f) => `- ${f.replace(/\.md$/, '')} (your own skill): ${String(fs.readFileSync(path.join(SKILDIR(), f), 'utf8')).split('\n').filter(Boolean)[0].slice(0, 100)}`);
  } catch {}
  return [lib, ...flat].filter(Boolean).join('\n');
};
export const readCustomSkill = (name) => { const n = String(name || '').toLowerCase(); const own = ownRead(n); if (own) return own; const s = customSkills().find((x) => x.name === n); return s ? s.text : ''; };

async function addTool(a) {
  const name = String(a.name || '').toLowerCase().trim();
  if (!NAME.test(name)) return 'error: name must be lowercase a-z0-9_ (3-40 chars)';
  if (builtins.has(name)) return `error: "${name}" is already a built-in tool; pick another name`;
  const description = String(a.description || '').slice(0, 400); if (description.length < 8) return 'error: give a one-line description';
  const code = String(a.code || ''); if (!code.trim()) return 'error: code is required (the body of an async function: use args.x and return a string)';
  if (code.length > 20000) return 'error: code too long (max 20000 chars)';
  let params = { type: 'object', properties: {} };
  try { if (a.params) params = typeof a.params === 'string' ? JSON.parse(a.params) : a.params; } catch (e) { return 'error: params is not valid JSON: ' + String(e.message).slice(0, 80); }
  const isFn = /^\s*async\s*(\(|function\b)/.test(code) || /^\s*function\b/.test(code) || /^\s*\(\s*[\w\s,={}]*\)\s*=>/.test(code);
  const exprOnly = !isFn && !/\breturn\b/.test(code) && !/[;\n]/.test(code.trim());
  const bodyCode = isFn ? null : (exprOnly ? 'return ' + code.trim() + ';' : code);
  const runSrc = isFn ? `async (args = {}, ctx = {}) => (await (${code.replace(/^\s*async\s+/, '').trim()}))(args, ctx)` : `async (args = {}, ctx = {}) => {\n${bodyCode}\n  }`;
  const src = `// tool written by Arow${a.why ? ' for: ' + String(a.why).replace(/[\r\n]/g, ' ').slice(0, 120) : ''}\nexport default {\n  name: ${JSON.stringify(name)},\n  description: ${JSON.stringify(description)},\n  params: ${JSON.stringify(params)},\n  run: ${runSrc},\n};\n`;
  fs.mkdirSync(PLUGDIR(), { recursive: true });
  const f = path.join(PLUGDIR(), name + '.mjs');
  const prev = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  fs.writeFileSync(f, src); touchState();
  try {
    const m = await import(pathToFileURL(f).href + '?v=' + Date.now());
    const d = m.default; if (typeof d?.run !== 'function') throw new Error('no run() exported');
    loaded.set(name, { description, params, run: d.run, file: name + '.mjs' });
  } catch (e) {
    if (prev) fs.writeFileSync(f, prev); else fs.rmSync(f, { force: true });
    return 'error: the tool did not load: ' + String(e.message).slice(0, 200) + '. Fix the code and try again.';
  }
  return `tool "${name}" is live now (loaded and kept after restart). Test it once with a small input, then use it. You have ${loaded.size} self-written tool(s).`;
}

function removeTool(a) {
  const name = String(a.name || '').toLowerCase().trim();
  if (!NAME.test(name) || !loaded.has(name)) return 'error: no such self-written tool';
  const p = path.join(PLUGDIR(), loaded.get(name).file); try { fs.rmSync(p, { force: true }); } catch {}
  loaded.delete(name); return `removed "${name}". Self-written tools left: ${loaded.size}`;
}

function addSkill(a) {
  const name = String(a.name || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 40);
  const text = String(a.text || '').slice(0, 8000);
  if (name.length < 3) return 'error: name must be 3+ chars';
  if (text.length < 20) return 'error: text too short (write the actual procedure)';
  // Goes into the skill library when it accepts it, so it shows in the index and can be patched later.
  const firstLine = text.split('\n').map((x) => x.trim()).find(Boolean) || '';
  const out = createSkill({ name, description: firstLine.replace(/^#+\s*/, '').slice(0, 160), body: text });
  if (!/^error:/.test(out)) { touchState(); return out; }
  if (/(password|api[ _-]?key|token|secret)\s*[:=]/i.test(text)) return out;
  if (/already exists/.test(out)) return out;
  fs.mkdirSync(SKILDIR(), { recursive: true });
  fs.writeFileSync(path.join(SKILDIR(), name + '.md'), text); touchState();
  return `skill "${name}" saved (${text.length} chars). Load it with use_skill name=${name}. Skills: ${customSkills().length}`;
}

function capabilities(ctx = {}) {
  const sk = customSkills();
  let ext = [];
  try { const ed = process.env.HUB_EXT || '/home/container/ext'; ext = fs.readdirSync(ed).filter((x) => fs.existsSync(path.join(ed, x, 'manifest.json'))); } catch {}
  return `built-in tools: ${builtins.size}\nself-written tools (${loaded.size}): ${[...loaded.keys()].join(', ') || 'none'}\nyour skills (${sk.length}): ${sk.map((s) => s.name).join(', ') || 'none'}\nbrowser extensions installed: ${ext.length}${ext.length ? ' (' + ext.join(', ') + ')' : ''}\nYou can add a tool with add_tool, a skill with add_skill.`;
}

const T = (name, description, properties = {}, required = []) => ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });
export const TOOLS_EXT = [
  T('add_tool', 'Write a NEW tool for yourself and load it immediately (kept after restart). Use this instead of saying you cannot do something. code = the body of an async function; use args.<field> for input and return a short string. Test the tool once after adding.', { name: { type: 'string' }, description: { type: 'string' }, params: { type: 'string', description: 'JSON schema of the inputs, e.g. {"type":"object","properties":{"url":{"type":"string"}},"required":["url"]}' }, code: { type: 'string' }, why: { type: 'string', description: 'the task that needed it' } }, ['name', 'description', 'code']),
  T('add_skill', 'Save a reusable procedure as your own skill (text). Load it later with use_skill. No secrets.', { name: { type: 'string' }, text: { type: 'string' } }, ['name', 'text']),
  T('remove_tool', 'Remove one of your self-written tools by name.', { name: { type: 'string' } }, ['name']),
  T('list_capabilities', 'What you can do right now: built-in tools, self-written tools, your skills, browser extensions. Use it before saying you cannot do something.'),
];
export const EXT_NAMES = new Set(TOOLS_EXT.map((t) => t.function.name));
export async function toolExt(name, a = {}, ctx = {}) {
  try {
    if (name === 'add_tool') return await addTool(a);
    if (name === 'add_skill') return addSkill(a);
    if (name === 'remove_tool') return removeTool(a);
    if (name === 'list_capabilities') return capabilities(ctx);
    return 'unknown tool';
  } catch (e) { return 'error: ' + String(e.message || e).slice(0, 250); }
}
