// Batch 2: image generation (Pollinations, free, no key), vision (NVIDIA VL models), speech-to-text (Groq whisper), text-to-speech (Edge read-aloud via node-edge-tts, free, unofficial).
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { chat } from './router.js';
const BRD = () => process.env.HUB_BR || '/home/container/br';
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36';
const safe = (root, p) => { const f = path.resolve(root, p); if (f !== root && !f.startsWith(root + path.sep)) throw new Error('path outside work dir'); return f; };
const MIME = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
async function loadImage(a, root) {
  if (a.url) { const r = await fetch(a.url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(40000) }); if (!r.ok) throw new Error('download status ' + r.status); return { buf: Buffer.from(await r.arrayBuffer()), mime: (r.headers.get('content-type') || 'image/jpeg').split(';')[0] }; }
  const f = safe(root, a.path); return { buf: fs.readFileSync(f), mime: MIME[path.extname(f).toLowerCase()] || 'image/jpeg' };
}
// A vision provider refuses a request whose body is over its cap (nvidia: 400000 characters, which a
// 300 KB photo already passes once it is base64). A phone photo is 2-4 MB, so shrink before sending
// instead of failing on a picture he can see perfectly well. ffmpeg is on the box; nothing to install.
export const VISION_MAX_BYTES = 240000;
export function shrinkForVision(buf, mime) {
  if (buf.length <= VISION_MAX_BYTES) return { buf, mime, shrunk: false };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vis-'));
  const inp = path.join(dir, 'in' + (mime === 'image/png' ? '.png' : '.jpg'));
  fs.writeFileSync(inp, buf);
  const tries = [[1280, '4'], [1024, '6'], [800, '8'], [640, '10']];
  let best = null;
  try {
    for (const [side, q] of tries) {
      const out = path.join(dir, 'out' + side + '.jpg');
      try {
        execFileSync(String(process.env.HUB_FFMPEG || 'ffmpeg'), ['-y', '-loglevel', 'error', '-i', inp,
          '-vf', `scale='min(${side},iw)':-2`, '-q:v', q, out], { timeout: 30000, stdio: 'pipe' });
      } catch { continue; }
      const b = fs.readFileSync(out);
      if (b.length && (!best || b.length < best.length)) best = b;
      if (b.length <= VISION_MAX_BYTES) return { buf: b, mime: 'image/jpeg', shrunk: true };
    }
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  if (best && best.length < buf.length) return { buf: best, mime: 'image/jpeg', shrunk: true };
  return { buf, mime, shrunk: false };
}

export async function describeBuf(buf, mime, question) {
  const s = shrinkForVision(buf, mime);
  const r = await chat([{ role: 'user', content: [{ type: 'text', text: question || 'Describe this image briefly and read any text in it.' }, { type: 'image_url', image_url: { url: `data:${s.mime};base64,${s.buf.toString('base64')}` } }] }], { role: 'vision', only: 'nvidia', timeoutMs: 40000 });
  const note = s.shrunk ? ` (image shrunk from ${Math.round(buf.length / 1024)} KB to ${Math.round(s.buf.length / 1024)} KB so the vision provider accepts it)` : '';
  return `[${r.model?.split('/').pop()}] ` + String(r.message.content || '').trim().slice(0, 3000) + note;
}
export async function transcribeBuf(buf, name = 'audio.ogg') {
  const key = globalThis.__HUBKEYS?.groq; if (!key) return 'error: no groq key';
  const fd = new FormData(); fd.append('file', new Blob([buf]), name); fd.append('model', 'whisper-large-v3-turbo'); fd.append('response_format', 'json');
  const r = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + key }, body: fd, signal: AbortSignal.timeout(60000) });
  const t = await r.text(); if (!r.ok) return 'error: groq ' + r.status + ' ' + t.slice(0, 120); try { return JSON.parse(t).text.trim(); } catch { return 'error: bad response'; }
}
import { stylePrompt, styleNames } from './styles.js';
export async function tool3(name, a, ctx) {
  const { root, session } = ctx;
  if (name === 'style_art') {
    const p = stylePrompt(String(a.subject || ''), a.style);
    if (!a.subject || !p) return 'error: need subject and style, one of: ' + styleNames().join(', ');
    return tool3('generate_image', { prompt: p, width: 768, height: 1024 }, ctx);
  }
  if (name === 'generate_image') {
    const w = Math.min(Number(a.width) || 768, 1280), h = Math.min(Number(a.height) || 768, 1280);
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(String(a.prompt).slice(0, 800))}?width=${w}&height=${h}&nologo=true&seed=${Math.floor(Math.random() * 1e6)}`;
    let lastErr = '';
    const KK = globalThis.__HUBKEYS || {};
    if (KK.cfai && KK.cfacct) {
      try {
        const t0 = Date.now();
        const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${String(KK.cfacct).trim()}/ai/run/@cf/black-forest-labs/flux-1-schnell`, { method: 'POST', headers: { authorization: 'Bearer ' + String(KK.cfai).trim(), 'content-type': 'application/json' }, body: JSON.stringify({ prompt: String(a.prompt).slice(0, 2000), steps: 8 }), signal: AbortSignal.timeout(60000) });
        const j = await r.json().catch(() => ({}));
        if (r.ok && j.result && j.result.image) {
          const buf = Buffer.from(j.result.image, 'base64');
          if (buf.length > 5000) {
            const fn = 'images/img_' + Date.now() + '.jpg'; const f = safe(root, fn); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf);
            for (const fn2 of session?.imageListeners || []) await fn2(buf, String(a.prompt).slice(0, 200));
            return `image generated (FLUX.1 schnell on Cloudflare Workers AI, free, 1024x1024, ${buf.length} bytes, ${((Date.now() - t0) / 1000).toFixed(1)}s), saved as ${fn} and sent to him. Not checked by a vision model unless you call describe_image.`;
          }
        }
        lastErr = 'cloudflare ' + r.status + ' ' + JSON.stringify(j.errors || '').slice(0, 100);
      } catch (e) { lastErr = 'cloudflare ' + e.message.slice(0, 80); }
    }
    for (let i = 0; i < 2; i++) {
      try {
        const r = await fetch(url, { headers: { 'user-agent': UA }, redirect: 'follow', signal: AbortSignal.timeout(90000) });
        if (!r.ok || !/image/.test(r.headers.get('content-type') || '')) { lastErr = 'status ' + r.status; continue; }
        const buf = Buffer.from(await r.arrayBuffer()); if (buf.length < 5000) { lastErr = 'tiny image ' + buf.length; continue; }
        const fn = 'images/img_' + Date.now() + '.jpg'; const f = safe(root, fn); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf);
        for (const fn2 of session?.imageListeners || []) await fn2(buf, String(a.prompt).slice(0, 200));
        return `image generated (Pollinations free service, ${w}x${h}, ${buf.length} bytes), saved as ${fn} and sent to him. Not checked by a vision model unless you call describe_image.`;
      } catch (e) { lastErr = e.message.slice(0, 80); }
    }
    return 'error: image generation failed: ' + lastErr;
  }
  if (name === 'describe_image') { try { const { buf, mime } = await loadImage(a, root); return await describeBuf(buf, mime, a.question); } catch (e) { return 'error: ' + e.message.slice(0, 200); } }
  if (name === 'transcribe_audio') { try { let buf; if (a.url) { const r = await fetch(a.url, { signal: AbortSignal.timeout(40000) }); buf = Buffer.from(await r.arrayBuffer()); } else buf = fs.readFileSync(safe(root, a.path)); return await transcribeBuf(buf, path.basename(a.path || 'audio.ogg')); } catch (e) { return 'error: ' + e.message.slice(0, 200); } }
  if (name === 'speak') {
    let EdgeTTS; try { EdgeTTS = createRequire(BRD() + '/')('node-edge-tts').EdgeTTS; } catch { return 'error: tts library not installed yet, try again in a minute'; }
    const hi = /[\u0900-\u097F]/.test(a.text) || a.lang === 'hi'; const voice = hi ? 'hi-IN-MadhurNeural' : 'en-IN-PrabhatNeural';
    const fn = 'audio/say_' + Date.now() + '.mp3'; const f = safe(root, fn); fs.mkdirSync(path.dirname(f), { recursive: true });
    try { await new EdgeTTS({ voice, lang: hi ? 'hi-IN' : 'en-IN', outputFormat: 'audio-24khz-48kbitrate-mono-mp3', timeout: 25000 }).ttsPromise(String(a.text).slice(0, 1500), f); } catch (e) { return 'error: tts failed: ' + String(e.message || e).slice(0, 100); }
    const buf = fs.readFileSync(f); if (buf.length < 1000) return 'error: tts produced no audio';
    for (const fn2 of session?.fileListeners || []) await fn2(buf, fn.split('/').pop());
    return `voice message (${voice}, ${buf.length} bytes mp3) generated and sent to him. Free Edge read-aloud voices (unofficial service).`;
  }
}
export const TOOLS3 = [
  { name: 'generate_image', description: 'Generate an image from a text prompt (FLUX.1 schnell, free; Pollinations only as fallback) and send it to him. Write the prompt in English, detailed. Output is 1024x1024.', parameters: { type: 'object', properties: { prompt: { type: 'string' }, width: { type: 'integer' }, height: { type: 'integer' } }, required: ['prompt'] } },
  { name: 'style_art', description: 'Make an image of a subject in one of 10 art styles (madhubani, ink wash, shadow puppet, paper cut-out, stained glass, anime, warli, blueprint, ukiyo-e, miniature painting) and send it to him. Use when he asks for a style, a style series or an "animation style" look; for a series call once per style.', parameters: { type: 'object', properties: { subject: { type: 'string' }, style: { type: 'string' } }, required: ['subject', 'style'] } },
  { name: 'describe_image', description: 'Look at an image (work-dir path or URL) with a vision model and answer a question about it or read its text.', parameters: { type: 'object', properties: { path: { type: 'string' }, url: { type: 'string' }, question: { type: 'string' } } } },
  { name: 'transcribe_audio', description: 'Speech-to-text of an audio/voice file (work-dir path or URL) using Groq whisper. Hindi and English.', parameters: { type: 'object', properties: { path: { type: 'string' }, url: { type: 'string' } } } },
  { name: 'speak', description: 'Turn text into a spoken voice message (mp3) and send it to him. Hindi (Devanagari) or English text.', parameters: { type: 'object', properties: { text: { type: 'string' }, lang: { type: 'string' } }, required: ['text'] } },
].map((t) => ({ type: 'function', function: t }));
export const T3NAMES = new Set(TOOLS3.map((t) => t.function.name));
