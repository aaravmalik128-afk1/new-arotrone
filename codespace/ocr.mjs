// OCR for the Codespace browser: characters out of a screenshot of the live page, or out of any image
// file, read by tesseract. It reports text and nothing else: it does not click, decide or fill anything,
// and it is never used to answer a challenge (see codespace/challenge.mjs for why that path stops at a
// human).
//
//   node codespace/ocr.mjs --page                      read the page he is looking at
//   node codespace/ocr.mjs --page --clip 0,0,900,400   read one region of it
//   node codespace/ocr.mjs --file shot.png             read an image on disk
//   node codespace/ocr.mjs --page --save shot.png      keep the screenshot it read
//   add --json for a machine-readable result, --lang for another language pack, --psm for a layout
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const TESS = () => process.env.HUB_TESSERACT || 'tesseract';

export const ocrAvailable = () => new Promise((resolve) => {
  let p;
  try { p = spawn(TESS(), ['--version']); } catch { return resolve(false); }
  p.on('error', () => resolve(false));
  p.on('close', (code) => resolve(code === 0));
});

// ocrBuffer(pngOrJpegBuffer) -> {text, chars, lines, ms, lang, psm, reason?}
// tesseract reads the image on stdin and writes the text on stdout, so nothing is written to disk here.
export function ocrBuffer(buf, { lang = 'eng', psm = '', timeoutMs = 30000 } = {}) {
  return new Promise((resolve) => {
    if (!buf || !buf.length) return resolve({ text: '', chars: 0, lines: 0, ms: 0, reason: 'nothing to read: the image was empty' });
    const t0 = Date.now();
    const args = ['stdin', 'stdout', '-l', String(lang), '--dpi', '144'];
    if (psm !== '' && psm != null) args.push('--psm', String(psm));
    let p;
    try { p = spawn(TESS(), args, { stdio: ['pipe', 'pipe', 'pipe'] }); }
    catch (e) { return resolve({ text: '', chars: 0, lines: 0, ms: 0, reason: 'could not run ' + TESS() + ': ' + String(e.message || e).slice(0, 120) }); }
    let out = '', err = '', done = false;
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); resolve({ ms: Date.now() - t0, lang: String(lang), psm: String(psm || ''), chars: 0, lines: 0, ...r }); };
    const timer = setTimeout(() => { try { p.kill('SIGKILL'); } catch { /* gone */ } finish({ text: '', reason: 'tesseract did not answer in ' + Math.round(Math.max(2000, timeoutMs) / 1000) + 's' }); }, Math.max(2000, timeoutMs));
    p.stdout.on('data', (c) => { out += String(c); });
    p.stderr.on('data', (c) => { err = (err + String(c)).slice(-400); });
    p.on('error', (e) => finish({ text: '', reason: 'could not run ' + TESS() + ': ' + String(e.message || e).slice(0, 120) }));
    p.on('close', (code) => {
      const text = out.replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
      if (code !== 0 && !text) return finish({ text: '', reason: 'tesseract exited ' + code + (err ? ': ' + String(err).split('\n').pop().slice(0, 120) : '') });
      const chars = text.replace(/\s+/g, '').length;
      // the "Invalid resolution" note is tesseract talking about the PNG header, not a failure
      const warning = /Warning/i.test(err) && !/Invalid resolution/i.test(err) ? String(err).split('\n')[0].slice(0, 120) : '';
      finish({ text, chars, lines: text ? text.split('\n').length : 0, ...(warning ? { warning } : {}) });
    });
    p.stdin.on('error', () => { /* tesseract closed early; the close handler has the reason */ });
    p.stdin.end(buf);
  });
}

export function ocrFile(file, opts = {}) {
  let buf;
  try { buf = fs.readFileSync(file); } catch (e) { return Promise.resolve({ text: '', chars: 0, lines: 0, reason: 'could not read ' + file + ': ' + String(e.message || e).slice(0, 120) }); }
  return ocrBuffer(buf, opts);
}

// A screenshot through CDP directly. page.screenshot waits for fonts and runs its own call into the
// page before every capture, and on a busy page that wait is what hangs; this is the same picture
// without it. A clip is honoured when it is given, and the whole viewport is the fallback.
export async function shotPage(page, { clip = null, timeoutMs = 15000 } = {}) {
  if (!page.__codespaceCdp) page.__codespaceCdp = await page.createCDPSession();
  const cdp = page.__codespaceCdp;
  const send = async (c) => {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png', ...(c ? { clip: { ...c, scale: 1 }, captureBeyondViewport: false } : { captureBeyondViewport: false }) });
    return Buffer.from(r.data, 'base64');
  };
  const withDeadline = (pr, what) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' timed out after ' + Math.round(timeoutMs / 1000) + 's')), timeoutMs))]);
  if (clip) {
    try { const b = await withDeadline(send(clip), 'clipped capture'); if (b.length) return b; } catch { /* fall through to the full frame */ }
  }
  return withDeadline(send(null), 'capture');
}

export async function ocrPage(page, { clip = null, ...opts } = {}) {
  let buf;
  try { buf = await shotPage(page, { clip }); }
  catch (e) { return { text: '', chars: 0, lines: 0, reason: 'could not screenshot the page: ' + String(e.message || e).slice(0, 120) }; }
  const r = await ocrBuffer(buf, opts);
  let url = '';
  try { url = page.url(); } catch { /* page gone */ }
  return { ...r, bytes: buf.length, url };
}

export function parseClip(s) {
  const m = String(s || '').split(',').map((x) => Number(String(x).trim()));
  if (m.length !== 4 || m.some((x) => !Number.isFinite(x))) return null;
  return { x: m[0], y: m[1], width: m[2], height: m[3] };
}

// ---- command line ----
const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const arg = (n, d) => { const i = process.argv.indexOf('--' + n); return i > -1 ? process.argv[i + 1] : d; };
  const has = (n) => process.argv.includes('--' + n);
  const asJson = has('json');
  const lang = arg('lang', 'eng');
  const psm = arg('psm', '');
  const save = arg('save', '');
  const clip = parseClip(arg('clip', ''));
  const file = arg('file', '');

  const fail = (reason) => { if (asJson) console.log(JSON.stringify({ ok: false, reason })); else console.error('ocr: ' + reason); process.exitCode = 1; };

  if (!file && !has('page')) {
    console.log('usage: node codespace/ocr.mjs --page [--clip x,y,w,h] [--save shot.png] | --file image.png  [--lang eng] [--psm 6] [--json]');
    process.exit(2);
  }
  if (!(await ocrAvailable())) fail('tesseract is not installed here (apt-get install tesseract-ocr)');

  if (file) {
    const r = await ocrFile(file, { lang, psm });
    if (asJson) console.log(JSON.stringify({ ok: !r.reason, file, ...r }));
    else if (r.reason) fail(r.reason);
    else console.log(r.text);
    process.exit();
  }

  const { withBrowser } = await import('./cdp.mjs');
  const out = await withBrowser(async (browser, page) => {
    if (save) {
      const buf = await shotPage(page, { clip });
      fs.mkdirSync(path.dirname(path.resolve(save)), { recursive: true });
      fs.writeFileSync(save, buf);
    }
    return ocrPage(page, { clip, lang, psm });
  }).catch((e) => ({ reason: String(e.message || e) }));

  if (out.reason) fail(out.reason);
  else if (asJson) console.log(JSON.stringify({ ok: true, url: out.url, bytes: out.bytes, chars: out.chars, lines: out.lines, ms: out.ms, text: out.text }));
  else console.log(out.text);
}
