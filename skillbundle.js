// Skill bundles: take a set of skills off one hub and put them on another as one file.
// A bundle is plain JSON: {format, version, name, created, skills:[{name, description, files:{path: text}}]}
// so it can be committed, mailed, or fetched from a URL. Everything installed is validated first:
// a skill name must match the skill library's own rule, a file must sit in references/, templates/ or
// scripts/, nothing may carry a secret, and nothing may be larger than the library allows.
import fs from 'node:fs';
import path from 'node:path';
import { SKILLS_ROOT, listSkills, parseSkill, invalidateSkillIndex } from './skills.js';

const NAME_RE = /^[a-z][a-z0-9-]{2,39}$/;
const FILE_RE = /^(references|templates|scripts)\/[a-z0-9][a-z0-9._-]{0,60}$/;
const SECRET_RE = /(ghp_[A-Za-z0-9]{10,}|github_pat_|gsk_[A-Za-z0-9]{10,}|nvapi-|sk-or-v1-|AIza[0-9A-Za-z_-]{20,}|\b\d{8,10}:[A-Za-z0-9_-]{30,}|password\s*[:=]\s*\S|api[_-]?key\s*[:=]\s*\S)/i;
const MAX_BODY = 20000;
const MAX_FILE = 12000;

const root = () => SKILLS_ROOT();

// Every file a skill owns, as {relative path: text}. Only the three known subdirectories are read.
function filesOf(name) {
  const dir = path.join(root(), name);
  const out = {};
  try { out['SKILL.md'] = fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'); } catch { return null; }
  for (const sub of ['references', 'templates', 'scripts']) {
    let names = [];
    try { names = fs.readdirSync(path.join(dir, sub)); } catch { continue; }
    for (const f of names) {
      if (!FILE_RE.test(sub + '/' + f)) continue;
      try { out[sub + '/' + f] = fs.readFileSync(path.join(dir, sub, f), 'utf8'); } catch {}
    }
  }
  return out;
}

export function exportBundle({ name = 'bundle', skills = [] } = {}) {
  const want = (Array.isArray(skills) ? skills : String(skills || '').split(',')).map((x) => String(x).trim()).filter(Boolean);
  const have = new Set(listSkills().map((s) => s.name));
  const missing = want.filter((n) => !have.has(n));
  if (!want.length) throw new Error('name at least one skill to bundle');
  if (missing.length) throw new Error('no such skill: ' + missing.join(', '));
  const out = { format: 'arow-skill-bundle', version: 1, name: String(name).slice(0, 60), created: new Date().toISOString(), skills: [] };
  for (const n of want) {
    const files = filesOf(n);
    if (!files) throw new Error('skill has no SKILL.md: ' + n);
    const meta = parseSkill(files['SKILL.md']).meta || {};
    out.skills.push({ name: n, description: String(meta.description || '').slice(0, 200), files });
  }
  return out;
}

// Read a bundle from a file path or an http(s) URL.
export async function readBundle(from) {
  const src = String(from || '').trim();
  if (/^https?:\/\//i.test(src)) {
    const r = await fetch(src, { signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error('bundle url said ' + r.status);
    return r.json();
  }
  const p = path.resolve(src);
  return JSON.parse(fs.readFileSync(p, 'utf8'));
}

// What is wrong with this bundle, if anything. Empty array means it can be installed.
export function checkBundle(b) {
  const bad = [];
  if (!b || b.format !== 'arow-skill-bundle') bad.push('not an arow skill bundle');
  const list = Array.isArray(b?.skills) ? b.skills : [];
  if (!list.length) bad.push('bundle has no skills');
  for (const s of list) {
    const n = String(s?.name || '');
    if (!NAME_RE.test(n)) bad.push('bad skill name: ' + n);
    const files = s?.files && typeof s.files === 'object' ? s.files : {};
    if (!files['SKILL.md']) bad.push(n + ': no SKILL.md');
    for (const [f, text] of Object.entries(files)) {
      if (f !== 'SKILL.md' && !FILE_RE.test(f)) bad.push(n + ': file not allowed: ' + f);
      const t = String(text ?? '');
      if (t.length > (f === 'SKILL.md' ? MAX_BODY : MAX_FILE)) bad.push(n + ': ' + f + ' is too long');
      if (SECRET_RE.test(t)) bad.push(n + ': ' + f + ' looks like it contains a secret');
    }
  }
  return bad;
}

// Install: a skill that already exists is replaced only when overwrite is true.
export function installBundle(b, { overwrite = false } = {}) {
  const bad = checkBundle(b);
  if (bad.length) return { error: bad.slice(0, 5).join('; ') };
  // The index is cached for 30s, so a skill written a moment ago is not in it: read it fresh here or an
  // install would overwrite a just-created skill without asking, and the library would not show what
  // this call just installed.
  const have = new Set(listSkills({ fresh: true }).map((s) => s.name));
  const installed = []; const skipped = [];
  for (const s of b.skills) {
    if (have.has(s.name) && !overwrite) { skipped.push(s.name); continue; }
    const dir = path.join(root(), s.name);
    fs.mkdirSync(dir, { recursive: true });
    for (const [f, text] of Object.entries(s.files)) {
      const target = path.join(dir, f);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(text));
    }
    installed.push(s.name);
  }
  if (installed.length) invalidateSkillIndex();
  return { installed, skipped };
}
