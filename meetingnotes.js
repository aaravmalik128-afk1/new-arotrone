// Meeting notes from a transcript. Teams (and Meet, and Zoom) hand out a .vtt; this reads the turns
// out of it and turns them into notes: what was decided, what someone has to do, what stayed open.
// Every line in the notes comes from the transcript chunks sent to the model, and an empty or
// unreadable transcript is an error rather than an invented meeting.
import fs from 'node:fs';
import path from 'node:path';
import { chat } from './router.js';

const clean = (s) => String(s || '').replace(/\r/g, '').replace(/[ \t]+/g, ' ').trim();

// One line of a cue: Teams writes "<v Aarav Malik>Aarav Malik</v>text" or just "Aarav Malik: text".
function splitSpeaker(line) {
  let m = /^<v(?:\s+([^>]*))?>(.*)$/.exec(line);
  if (m) {
    let rest = m[2].replace(/<\/v>/g, '');
    const name = clean(m[1] || '');
    if (name) return { speaker: name, text: clean(rest.replace(new RegExp('^' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*:?\\s*'), '')) };
    return { speaker: '', text: clean(rest) };
  }
  m = /^([A-Z][\w.'-]*(?:\s+[A-Z][\w.'-]*){0,3})\s*:\s*(.+)$/.exec(line);
  if (m) return { speaker: clean(m[1]), text: clean(m[2]) };
  return { speaker: '', text: clean(line) };
}

// VTT and SRT share the shape: an optional index, a timing line, then the text until a blank line.
export function parseTranscript(text) {
  const raw = String(text || '').replace(/\r/g, '');
  const lines = raw.split('\n');
  const turns = [];
  let format = 'text';
  if (/^WEBVTT/m.test(raw)) format = 'vtt';
  else if (/^\d+\s*\n\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(raw)) format = 'srt';
  let cur = null;
  const flush = () => { if (cur && cur.text) turns.push(cur); cur = null; };
  for (const line of lines) {
    if (/^\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->/.test(line) || /^\d{1,2}:\d{2}[,.]\d{2}\s*-->/.test(line)) {
      flush();
      const start = line.split(/\s*-->/)[0].trim();
      cur = { start, speaker: '', text: '' };
      continue;
    }
    if (/^(WEBVTT|NOTE\b|Kind:|Language:|STYLE)/i.test(line)) continue;
    if (!line.trim()) { flush(); continue; }
    if (/^\d+$/.test(line.trim()) && !cur) continue;
    const { speaker, text: t } = splitSpeaker(line);
    // In a plain "Name: text" transcript every line is its own turn; inside a cue the lines belong
    // to the cue. A new speaker name therefore closes the turn that was open.
    if (speaker && cur && cur.speaker && speaker !== cur.speaker) flush();
    if (!cur) cur = { start: '', speaker, text: '' };
    if (speaker && !cur.speaker) cur.speaker = speaker;
    cur.text = (cur.text ? cur.text + ' ' : '') + t;
  }
  flush();
  // Merge consecutive cues from the same speaker so a chunk reads as a person talking, not as captions.
  const merged = [];
  for (const t of turns) {
    const last = merged[merged.length - 1];
    if (last && last.speaker && last.speaker === t.speaker) last.text = (last.text + ' ' + t.text).trim();
    else merged.push({ ...t });
  }
  return { format, turns: merged.filter((t) => t.text) };
}

export function toText(turns) {
  return turns.map((t) => (t.speaker ? t.speaker + ': ' : '') + t.text).join('\n');
}

// Split into chunks that keep whole turns together.
export function chunk(turns, size = 6000) {
  const out = []; let cur = '';
  for (const t of turns) {
    const line = (t.speaker ? t.speaker + ': ' : '') + t.text;
    if (cur && cur.length + line.length > size) { out.push(cur); cur = ''; }
    cur += (cur ? '\n' : '') + line;
  }
  if (cur) out.push(cur);
  return out;
}

const CHUNK_PROMPT = 'You are reading one part of a meeting transcript. Report only these three things, and only if this part actually contains them: (1) a decision that was actually made here, (2) a commitment someone makes for the future - a phrase with will, going to, need to, I will, by <a day>, or who is doing what next, (3) a question that is left open. Ignore background stories, past narration, opinions and anything that is not one of those three. Quote a short phrase as the evidence for each line. If this part has none of the three, answer exactly: none.';
const MERGE_PROMPT = 'You are writing the notes of a meeting from notes taken part by part. Write markdown with these sections and nothing else: "## Summary" (3-5 bullets on what the meeting was about), "## Decisions" (only decisions actually made), "## Action items" (only future work, each as "- [ ] person: what they will do"; a past statement is not an action item), "## Open questions". Use only what the part-notes say, and drop a part that answered "none". If a section has nothing, write "- none".';

// The pipeline: parse, chunk, one model call per chunk, one merge call, one markdown file.
export async function notes({ text = '', file = '', title = 'Meeting notes', out = '', workDir = process.env.HUB_WORK || '/home/container/work', chatFn = chat, maxChunks = 12 } = {}) {
  let body = String(text || '');
  if (!body && file) {
    const full = path.resolve(workDir, String(file));
    if (!full.startsWith(path.resolve(workDir) + path.sep)) throw new Error('file must stay inside the work dir');
    if (!fs.existsSync(full)) throw new Error('no such file in the work dir: ' + file);
    body = fs.readFileSync(full, 'utf8');
  }
  if (!body.trim()) throw new Error('give a transcript, as text or a file');
  const { format, turns } = parseTranscript(body);
  if (!turns.length) throw new Error('no speaker turns found in the transcript');
  const chunks = chunk(turns).slice(0, maxChunks);
  const parts = [];
  for (const c of chunks) {
    const r = await chatFn([{ role: 'system', content: CHUNK_PROMPT }, { role: 'user', content: c }], { role: 'chat', timeoutMs: 90000 });
    const t = String(r?.message?.content || '').trim();
    if (t) parts.push(t);
  }
  if (!parts.length) throw new Error('the model returned nothing for every part');
  const merged = await chatFn([{ role: 'system', content: MERGE_PROMPT }, { role: 'user', content: parts.map((p, i) => 'Part ' + (i + 1) + ':\n' + p).join('\n\n') }], { role: 'chat', timeoutMs: 120000 });
  const md = String(merged?.message?.content || '').trim();
  if (!md) throw new Error('the merge pass returned nothing');
  const doc = '# ' + String(title).slice(0, 120) + '\n\n_From a ' + format.toUpperCase() + ' transcript: ' + turns.length + ' turns, ' + chunks.length + ' part(s)._\n\n' + md + '\n';
  const dir = path.resolve(workDir);
  fs.mkdirSync(dir, { recursive: true });
  const target = out ? path.resolve(dir, out) : path.join(dir, 'meeting-notes-' + Date.now().toString(36) + '.md');
  if (!target.startsWith(dir + path.sep)) throw new Error('out must stay inside the work dir');
  fs.writeFileSync(target, doc);
  return { file: target, format, turns: turns.length, chunks: chunks.length, bytes: doc.length, speakers: [...new Set(turns.map((t) => t.speaker).filter(Boolean))].slice(0, 20) };
}
