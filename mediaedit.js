// Media editing with the one tool this box actually has: ffmpeg.
//
// Trim, convert, compress, cut vertical clips and burn subtitles are all ffmpeg jobs. Every action
// checks the binary and the exact filter or encoder it needs before it promises anything, so a build
// without libx264 says so instead of failing halfway through a render.
// Adapted from an MIT-licensed agent design; the copyright and permission text is kept in
// THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

export const ffmpegBin = () => String(process.env.HUB_FFMPEG || 'ffmpeg');

const run = (args, timeout = 300000, extraEnv = {}) => new Promise((resolve) => {
  execFile(ffmpegBin(), args, { timeout, maxBuffer: 8 * 1024 * 1024, encoding: 'buffer', env: { ...process.env, ...extraEnv } }, (err, stdout, stderr) => {
    const errText = Buffer.concat([stdout || Buffer.alloc(0), stderr || Buffer.alloc(0)]).toString('utf8');
    resolve({ ok: !err, code: err ? (err.code ?? 1) : 0, out: errText, killed: !!(err && err.killed) });
  });
});

// What this ffmpeg can do. Cached: it costs one process per hub, not one per call.
let capsCache = null;
export async function caps() {
  if (capsCache) return capsCache;
  const v = await run(['-version'], 10000);
  if (!v.ok) {
    capsCache = { ok: false, reason: 'ffmpeg is not runnable here (' + String(v.out).split('\n')[0].slice(0, 160) + ')' };
    return capsCache;
  }
  const [filters, encoders, x11] = await Promise.all([
    run(['-hide_banner', '-filters'], 15000),
    run(['-hide_banner', '-encoders'], 15000),
    run(['-hide_banner', '-h', 'demuxer=x11grab'], 10000),
  ]);
  const has = (text, name) => new RegExp('\\s' + name + '\\s').test(text);
  capsCache = {
    ok: true,
    version: String(v.out).split('\n')[0].slice(0, 120),
    subtitles: has(filters.out, 'subtitles'),
    scale: has(filters.out, 'scale'),
    drawtext: has(filters.out, 'drawtext'),
    x264: has(encoders.out, 'libx264'),
    aac: has(encoders.out, 'aac'),
    mp3: has(encoders.out, 'libmp3lame'),
    vp9: has(encoders.out, 'libvpx-vp9'),
    x11grab: !/Unknown format/i.test(x11.out) && !/not recognized/i.test(x11.out),
  };
  return capsCache;
}

export async function mediaReport() {
  const c = await caps();
  if (!c.ok) return 'unavailable: ' + c.reason;
  return 'ffmpeg ' + c.version + ' | ' + ['x264', 'aac', 'mp3', 'vp9', 'scale', 'subtitles', 'drawtext', 'x11grab']
    .map((k) => k + (c[k] ? ' yes' : ' no')).join(', ');
}

// Duration from ffmpeg itself, because this box has no ffprobe.
export async function duration(file) {
  const r = await run(['-hide_banner', '-i', file], 20000);
  const m = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(r.out);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

const inside = (root, p) => {
  const abs = path.resolve(root, String(p || ''));
  if (!abs.startsWith(path.resolve(root) + path.sep)) throw new Error('path must stay inside the work dir');
  return abs;
};

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');

const parseTime = (v, fallback = 0) => {
  if (v === undefined || v === null || v === '') return fallback;
  if (typeof v === 'number') return v;
  const s = String(v).trim();
  if (/^\d+(\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(':').map(Number);
  if (parts.some((n) => Number.isNaN(n))) return fallback;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
};

const tail = (t) => String(t).trim().split('\n').slice(-4).join(' | ').slice(0, 300);

async function need(what, key) {
  const c = await caps();
  if (!c.ok) return 'unavailable: ' + c.reason;
  if (key && !c[key]) return 'unavailable: this ffmpeg build has no ' + what + ' (' + key + '), so this job cannot run here.';
  return null;
}

// ---- film assemble ----
// Several clips into one film, in the order given, with an optional audio track. Clips rarely share a size
// or a frame rate, so every input is scaled and padded to the same canvas first and the concat filter runs
// on those normalised streams; the concat demuxer would refuse mixed inputs and silently drop audio.
export async function filmAssemble(root, args = {}) {
  try {
    const list = (Array.isArray(args.clips) ? args.clips : String(args.clips || '').split(',')).map((x) => String(x).trim()).filter(Boolean);
    if (list.length < 2) return 'error: give clips - two or more video files in the work dir, in order';
    const files = [];
    for (const p of list) {
      const f = inside(root, p);
      if (!fs.existsSync(f)) return 'error: no such file in the work dir: ' + p;
      files.push(f);
    }
    const gate = await need('libx264 encoder', 'x264');
    if (gate) return gate;
    const W = Math.max(160, Math.min(1920, Number(args.width) || 1280));
    const H = Math.max(160, Math.min(1080, Number(args.height) || 720));
    const fps = Math.max(10, Math.min(60, Number(args.fps) || 30));
    let audio = null;
    if (args.audio) {
      audio = inside(root, args.audio);
      if (!fs.existsSync(audio)) return 'error: no such audio file in the work dir: ' + args.audio;
    }
    const parts = files.map((_, i) => '[' + i + ':v]scale=' + W + ':' + H + ':force_original_aspect_ratio=decrease,pad=' + W + ':' + H + ':(ow-iw)/2:(oh-ih)/2:color=black,fps=' + fps + ',setsar=1[v' + i + ']');
    const chain = files.map((_, i) => '[v' + i + ']').join('') + 'concat=n=' + files.length + ':v=1:a=0[vout]';
    const out = inside(root, args.out || path.join('film-' + stamp() + '.mp4'));
    const inputs = files.flatMap((f) => ['-i', f]);
    const aIn = audio ? ['-i', audio] : [];
    const map = audio ? ['-map', '[vout]', '-map', String(files.length) + ':a', '-shortest', '-c:a', 'aac', '-b:a', '128k'] : ['-map', '[vout]'];
    const r = await run(['-hide_banner', '-loglevel', 'error', ...inputs, ...aIn, '-filter_complex', parts.join(';') + ';' + chain, ...map,
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(Number(args.crf) || 23), '-pix_fmt', 'yuv420p', '-y', out]);
    if (!r.ok) return 'error: ffmpeg could not assemble the film: ' + tail(r.out);
    const total = await duration(out);
    const before = files.reduce((n, f) => n + fs.statSync(f).size, 0);
    const bytes = fs.statSync(out).size;
    return 'assembled ' + files.length + ' clips into ' + path.relative(root, out) + ' - ' + (total ? total.toFixed(1) + 's' : 'duration unknown') +
      ', ' + W + 'x' + H + ' at ' + fps + ' fps' + (audio ? ', with ' + path.basename(audio) + ' as the audio track' : ', no audio track') +
      ', ' + Math.round(before / 1024) + ' KB of input -> ' + Math.round(bytes / 1024) + ' KB';
  } catch (e) {
    return 'error: ' + String(e.message || 'assemble failed').slice(0, 200);
  }
}

// ---- image resize ----
// ffmpeg alone, because this box has no ImageMagick, no PIL and no ffprobe: the source size comes out of
// ffmpeg's own stream line, and the resize is one scale filter. The target is computed here rather than
// with ffmpeg's expression language, so the reply can say the real numbers before and after.
export async function imageDims(file) {
  const r = await run(['-hide_banner', '-i', file], 20000);
  const m = /Stream #\d+:\d+.*?: Video: .*?, (\d+)x(\d+)[ ,\[]/.exec(r.out) || /Video: .*?, (\d+)x(\d+)[ ,\[]/.exec(r.out);
  return m ? { w: Number(m[1]), h: Number(m[2]) } : null;
}

export async function imageResize(root, args = {}) {
  try {
    const src = inside(root, args.path || args.input);
    if (!fs.existsSync(src)) return 'error: no such file in the work dir: ' + args.path;
    const ext = path.extname(src).toLowerCase();
    const OK = ['.jpg', '.jpeg', '.png', '.webp', '.bmp'];
    if (!OK.includes(ext)) return 'error: image_resize takes ' + OK.join(', ') + ' and ' + ext + ' is not one of them';
    const dims = await imageDims(src);
    if (!dims) return 'error: no image in ' + path.basename(src) + ' that ffmpeg can read (it is not a picture, or the file is broken)';
    const want = { width: Number(args.width) || 0, height: Number(args.height) || 0, max: Number(args.max) || 0 };
    if (!want.width && !want.height && !want.max) return 'error: give width, height or max (the longest side) - without one of them there is nothing to resize';
    for (const k of ['width', 'height', 'max']) {
      const v = want[k];
      if (v && (v < 8 || v > 8000)) return 'error: ' + k + ' must be between 8 and 8000 pixels, got ' + v;
    }
    let w = want.width, h = want.height;
    if (want.max && !w && !h) { if (dims.w >= dims.h) w = Math.min(want.max, dims.w); else h = Math.min(want.max, dims.h); }
    // -2 keeps the aspect ratio and rounds to an even number, which every encoder here accepts
    const vf = 'scale=' + (w || -2) + ':' + (h || -2);
    const quality = Math.max(1, Math.min(100, Number(args.quality) || 82));
    const qv = String(Math.max(2, Math.min(31, Math.round(31 - (quality / 100) * 29))));
    const base = path.basename(src).replace(/\.[^.]+$/, '');
    const out = inside(root, args.out || path.join(path.dirname(path.relative(root, src)), base + '-resized' + ext));
    const enc = ['.jpg', '.jpeg'].includes(ext) ? ['-q:v', qv] : ext === '.webp' ? ['-quality', String(quality)] : [];
    const r = await run(['-hide_banner', '-loglevel', 'error', '-i', src, '-vf', vf, ...enc, '-y', out]);
    if (!r.ok) return 'error: ffmpeg could not resize it: ' + tail(r.out);
    const after = await imageDims(out);
    const before = fs.statSync(src).size, bytes = fs.statSync(out).size;
    const grew = bytes > before;
    return 'resized ' + dims.w + 'x' + dims.h + ' -> ' + (after ? after.w + 'x' + after.h : '?') + ' (' + ext.replace('.', '') +
      (enc.length ? ', quality ' + quality : '') + '), ' + Math.round(before / 1024) + ' KB -> ' + Math.round(bytes / 1024) + ' KB' +
      (grew ? ' (bigger than the original - lower the quality or the size if that was not wanted)' : '') + ', saved as ' + path.relative(root, out);
  } catch (e) {
    return 'error: ' + String(e.message || 'resize failed').slice(0, 200);
  }
}

// ---- trim ----
export async function videoTrim(root, args = {}) {
  try {
    const src = inside(root, args.path || args.input);
    if (!fs.existsSync(src)) return 'error: no such file in the work dir: ' + args.path;
    const total = await duration(src);
    const start = Math.max(0, parseTime(args.start, 0));
    let end = args.end !== undefined && args.end !== null && args.end !== '' ? parseTime(args.end, 0) : (total ? total : start + 30);
    if (total && start >= total) return 'error: start (' + start + 's) is past the end of the video (' + Math.round(total) + 's)';
    if (end <= start) return 'error: end has to be after start';
    if (total) end = Math.min(end, total);
    const out = inside(root, args.out || path.join(path.dirname(path.relative(root, src)), path.basename(src).replace(/\.[^.]+$/, '') + '-trim-' + Math.round(start) + '-' + Math.round(end) + '.mp4'));
    // A stream copy is instant and lossless; if the cut lands off a keyframe it still works, just
    // starting a fraction early, so it is the default. reencode=true is exact but slower.
    const reencode = !!args.reencode;
    const gate = reencode ? await need('libx264 encoder', 'x264') : null;
    if (gate) return gate;
    const vcodec = reencode ? ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20'] : ['-c', 'copy'];
    const r = await run(['-hide_banner', '-loglevel', 'error', '-ss', String(start), '-to', String(end), '-i', src, ...vcodec, ...(reencode ? ['-c:a', 'aac'] : []), '-y', out]);
    if (!r.ok) return 'error: ffmpeg could not cut it: ' + tail(r.out);
    return 'wrote ' + path.relative(root, out) + ' (' + (Math.round((end - start) * 10) / 10) + 's of ' + (total ? Math.round(total) + 's' : 'the video') + ', ' + Math.round(fs.statSync(out).size / 1024) + ' KB)';
  } catch (e) { return 'error: ' + String(e.message || 'trim failed').slice(0, 240); }
}

// ---- convert ----
const TARGETS = {
  mp4: { v: ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23'], a: ['-c:a', 'aac', '-b:a', '128k'], cap: 'x264' },
  webm: { v: ['-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '34'], a: ['-c:a', 'libopus', '-b:a', '96k'], cap: 'vp9' },
  mp3: { a: ['-vn', '-c:a', 'libmp3lame', '-b:a', '192k'], cap: 'mp3' },
  wav: { a: ['-vn', '-c:a', 'pcm_s16le'], cap: null },
  m4a: { a: ['-vn', '-c:a', 'aac', '-b:a', '160k'], cap: 'aac' },
  gif: { v: ['-vf', 'fps=12,scale=640:-1:flags=lanczos'], a: ['-an'], cap: null },
};

export async function videoConvert(root, args = {}) {
  try {
    const src = inside(root, args.path || args.input);
    if (!fs.existsSync(src)) return 'error: no such file in the work dir: ' + args.path;
    const to = String(args.to || args.format || '').toLowerCase().replace(/^\./, '');
    if (!TARGETS[to]) return 'error: convert to one of ' + Object.keys(TARGETS).join(', ');
    const gate = await need('the encoder for ' + to, TARGETS[to].cap);
    if (gate) return gate;
    const out = inside(root, args.out || path.join(path.dirname(path.relative(root, src)), path.basename(src).replace(/\.[^.]+$/, '') + '.' + to));
    const spec = TARGETS[to];
    const r = await run(['-hide_banner', '-loglevel', 'error', '-i', src, ...(spec.v || []), ...(spec.a || []), '-y', out]);
    if (!r.ok) return 'error: ffmpeg could not convert it: ' + tail(r.out);
    const d = await duration(out);
    return 'wrote ' + path.relative(root, out) + ' (' + Math.round(fs.statSync(out).size / 1024) + ' KB' + (d ? ', ' + Math.round(d) + 's' : '') + ')';
  } catch (e) { return 'error: ' + String(e.message || 'convert failed').slice(0, 240); }
}

// ---- compress ----
export async function videoCompress(root, args = {}) {
  try {
    const src = inside(root, args.path || args.input);
    if (!fs.existsSync(src)) return 'error: no such file in the work dir: ' + args.path;
    const gate = await need('libx264 encoder', 'x264');
    if (gate) return gate;
    const total = await duration(src);
    const before = fs.statSync(src).size;
    const maxH = Number(args.height) || 720;
    const targetMb = Number(args.target_mb) || 0;
    const vf = 'scale=-2:min(' + maxH + '\\,ih)';
    let vArgs;
    if (targetMb > 0 && total) {
      // aim the bitrate at the requested size, leaving room for audio
      const kbps = Math.max(120, Math.floor((targetMb * 8192) / total) - 96);
      vArgs = ['-c:v', 'libx264', '-preset', 'veryfast', '-b:v', kbps + 'k', '-maxrate', Math.round(kbps * 1.3) + 'k', '-bufsize', Math.round(kbps * 2) + 'k'];
    } else {
      vArgs = ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(Number(args.crf) || 28)];
    }
    const out = inside(root, args.out || path.join(path.dirname(path.relative(root, src)), path.basename(src).replace(/\.[^.]+$/, '') + '-small.mp4'));
    const r = await run(['-hide_banner', '-loglevel', 'error', '-i', src, '-vf', vf, ...vArgs, '-c:a', 'aac', '-b:a', '96k', '-y', out]);
    if (!r.ok) return 'error: ffmpeg could not compress it: ' + tail(r.out);
    const after = fs.statSync(out).size;
    const pct = before ? Math.round((after / before) * 100) : 0;
    return 'wrote ' + path.relative(root, out) + ' (' + Math.round(before / 1024) + ' KB to ' + Math.round(after / 1024) + ' KB, ' + pct + '% of the original, ' + maxH + 'p)';
  } catch (e) { return 'error: ' + String(e.message || 'compress failed').slice(0, 240); }
}

// ---- vertical clips ----
export async function videoShorts(root, args = {}) {
  try {
    const src = inside(root, args.path || args.input);
    if (!fs.existsSync(src)) return 'error: no such file in the work dir: ' + args.path;
    const gate = await need('libx264 encoder', 'x264');
    if (gate) return gate;
    const total = await duration(src);
    if (!total) return 'error: could not read the duration of ' + args.path;
    const count = Math.max(1, Math.min(6, Number(args.count) || 3));
    const clip = Math.max(3, Math.min(60, Number(args.seconds) || 15));
    // Spread the clips across the video, and never let one run past the end.
    const usable = Math.max(0, total - clip);
    const starts = Array.from({ length: count }, (_, i) => (count === 1 ? 0 : Math.round((usable * i) / (count - 1))));
    const written = [];
    for (const start of starts) {
      const out = inside(root, path.join(path.dirname(path.relative(root, src)), path.basename(src).replace(/\.[^.]+$/, '') + '-9x16-' + (starts.indexOf(start) + 1) + '.mp4'));
      // centre crop to 9:16 then scale to 720x1280: a vertical clip with no black bars
      const vf = 'crop=ih*9/16:ih,scale=720:1280:flags=lanczos';
      const r = await run(['-hide_banner', '-loglevel', 'error', '-ss', String(start), '-t', String(clip), '-i', src, '-vf', vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'aac', '-b:a', '128k', '-y', out]);
      if (!r.ok) return 'error: ffmpeg could not cut clip ' + (written.length + 1) + ': ' + tail(r.out);
      written.push(path.relative(root, out) + ' (from ' + start + 's)');
    }
    return 'wrote ' + written.length + ' vertical clips of ' + clip + 's from a ' + Math.round(total) + 's video: ' + written.join(', ');
  } catch (e) { return 'error: ' + String(e.message || 'shorts failed').slice(0, 240); }
}

// ---- burned subtitles ----
export async function burnSubtitles(root, args = {}) {
  try {
    const src = inside(root, args.path || args.input);
    const srt = inside(root, args.subtitles || args.srt);
    if (!fs.existsSync(src)) return 'error: no such video in the work dir: ' + args.path;
    if (!fs.existsSync(srt)) return 'error: no such subtitle file in the work dir: ' + (args.subtitles || args.srt);
    const gate = await need('the subtitles filter (libass)', 'subtitles');
    if (gate) return gate;
    const out = inside(root, args.out || path.join(path.dirname(path.relative(root, src)), path.basename(src).replace(/\.[^.]+$/, '') + '-subbed.mp4'));
    // The filter argument is a path inside a filtergraph: escape the characters that would split it.
    const esc = srt.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
    const style = String(args.style || 'FontSize=20,Outline=2,Shadow=1,MarginV=40');
    // Hindi and other Indic text rendered as empty boxes until fontconfig was pointed at the hub's own
    // font directory: libass in this build takes its faces from fontconfig, and the system config knows
    // nothing about /home/container/fonts. fontsdir on the filter did not help; FONTCONFIG_FILE did.
    const fontsConf = String(process.env.HUB_FONTS_CONF || '/home/container/fonts/fonts.conf');
    const fontEnv = fs.existsSync(fontsConf) ? { FONTCONFIG_FILE: fontsConf } : {};
    const r = await run(['-hide_banner', '-loglevel', 'error', '-i', src, '-vf', "subtitles='" + esc + "':force_style='" + style.replace(/'/g, '') + "'", '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-c:a', 'copy', '-y', out], 300000, fontEnv);
    if (!r.ok) return 'error: ffmpeg could not burn the subtitles: ' + tail(r.out);
    return 'wrote ' + path.relative(root, out) + ' with the subtitles burned in (' + Math.round(fs.statSync(out).size / 1024) + ' KB)';
  } catch (e) { return 'error: ' + String(e.message || 'burn failed').slice(0, 240); }
}



// ---- short sound effects, synthesised by ffmpeg ----
// No sample library and no model: each effect is a tiny filter graph. That is honest about what it is
// (tones and shaped noise) and costs nothing.
const SFX = {
  ding: { build: (d) => 'sine=frequency=880:duration=' + d, filters: 'volume=0.6' },
  beep: { build: (d) => 'sine=frequency=1000:duration=' + d, filters: 'volume=0.5' },
  chime: { build: (d) => 'sine=frequency=660:duration=' + d, filters: 'volume=0.45' },
  thud: { build: (d) => 'sine=frequency=90:duration=' + d, filters: 'volume=0.8' },
  click: { build: (d) => 'anoisesrc=duration=' + d + ':color=white:amplitude=0.6', filters: 'highpass=f=2000,volume=0.4' },
  whoosh: { build: (d) => 'anoisesrc=duration=' + d + ':color=pink:amplitude=0.5', filters: 'highpass=f=300,lowpass=f=3000,volume=0.5' },
  riser: { build: (d) => "aevalsrc=sin(2*PI*(180+900*t)*t):d=" + d, filters: 'volume=0.45' },
};

export async function makeSound(root, args = {}) {
  const kind = String(args.kind || 'ding').toLowerCase();
  const spec = SFX[kind];
  if (!spec) return 'error: unknown sound "' + kind + '". Use: ' + Object.keys(SFX).join(', ');
  const gate = await need('an audio encoder', 'aac');
  if (gate) return gate;
  const d = Math.max(0.05, Math.min(10, Number(args.seconds) || 0.6));
  const out = inside(root, args.out || (kind + '-' + stamp() + '.m4a'));
  const fade = 'afade=t=in:st=0:d=0.01,afade=t=out:st=' + Math.max(0.02, d - 0.08).toFixed(2) + ':d=0.08';
  const r = await run(['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', spec.build(d), '-af', fade + ',' + spec.filters, '-c:a', 'aac', '-b:a', '128k', '-y', out]);
  if (!r.ok) return 'error: ffmpeg could not make the sound: ' + tail(r.out);
  return 'wrote ' + path.relative(root, out) + ' (' + kind + ', ' + d.toFixed(2) + 's, ' + Math.round(fs.statSync(out).size / 1024) + ' KB)';
}

// Put a sound onto a video at a moment: the original audio is kept and the effect is mixed in.
export async function addSoundToVideo(root, args = {}) {
  try {
    const video = inside(root, args.video || args.path);
    const sfx = inside(root, args.sound || args.sfx);
    if (!fs.existsSync(video)) return 'error: no such video in the work dir: ' + (args.video || args.path);
    if (!fs.existsSync(sfx)) return 'error: no such sound in the work dir: ' + (args.sound || args.sfx);
    const gate = await need('libx264 encoder', 'x264');
    if (gate) return gate;
    const at = Math.max(0, Number(args.at) || 0);
    const vol = Math.max(0.05, Math.min(3, Number(args.volume) || 0.8));
    const out = inside(root, args.out || path.join(path.dirname(path.relative(root, video)), path.basename(video).replace(/\.[^.]+$/, '') + '-sfx.mp4'));
    const delayMs = Math.round(at * 1000);
    const graph = '[1:a]volume=' + vol + ',adelay=' + delayMs + '|' + delayMs + '[s];[0:a][s]amix=inputs=2:duration=first:dropout_transition=0[a]';
    const r = await run(['-hide_banner', '-loglevel', 'error', '-i', video, '-i', sfx, '-filter_complex', graph, '-map', '0:v', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '160k', '-y', out]);
    if (!r.ok) return 'error: ffmpeg could not mix the sound in: ' + tail(r.out);
    return 'wrote ' + path.relative(root, out) + ' with ' + path.basename(sfx) + ' at ' + at + 's (volume ' + vol + ')';
  } catch (e) { return 'error: ' + String(e.message || 'could not add the sound').slice(0, 240); }
}

export const SFX_KINDS = Object.keys(SFX);

// ---- screen recording: frames in, an mp4 out ----
// Chrome's screencast hands back JPEG frames with a timestamp each. This turns those frames into a
// real mp4 with ffmpeg, so a browser session can be recorded on a headless box with no display
// capture device at all. Kept here, apart from the capture, so it can be proven without a browser.
export async function framesToMp4(frames = [], outPath, opts = {}) {
  if (!frames.length) throw new Error('no frames were captured');
  const gate = await need('libx264 encoder', 'x264');
  if (gate) throw new Error(gate.replace(/^unavailable: /, ''));
  const dir = path.dirname(outPath);
  fs.mkdirSync(dir, { recursive: true });
  const width = Number(opts.width) || 1280;
  const height = Number(opts.height) || 720;
  const fps = Number(opts.fps) || 15;
  const list = path.join(dir, 'frames-' + Date.now() + '.txt');
  const lines = [];
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i];
    const next = frames[i + 1];
    const dur = next ? Math.max(1 / 60, (next.ts - f.ts)) : Math.max(1 / 30, Number(opts.tail) || 0.2);
    lines.push("file '" + String(f.file).replace(/'/g, "'\\''") + "'", 'duration ' + dur.toFixed(4));
  }
  // the concat demuxer repeats the last frame without this line
  lines.push("file '" + String(frames[frames.length - 1].file).replace(/'/g, "'\\''") + "'");
  fs.writeFileSync(list, lines.join('\n') + '\n');
  const vf = 'scale=' + width + ':' + height + ':force_original_aspect_ratio=decrease,pad=' + width + ':' + height + ':(ow-iw)/2:(oh-ih)/2:color=black,fps=' + fps;
  const r = await run(['-hide_banner', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', vf, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-y', outPath]);
  try { fs.unlinkSync(list); } catch {}
  if (!r.ok) throw new Error('ffmpeg could not build the video: ' + tail(r.out));
  return { path: outPath, frames: frames.length, bytes: fs.statSync(outPath).size };
}

export const TOOLS_MEDIA_EDIT = [
  {
    type: 'function',
    function: {
      name: 'video_trim',
      description: 'Cut a clip out of a video in the work dir. Lossless and instant by default; reencode=true is frame-exact but slower.',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'video in the work dir' }, start: { type: 'string', description: 'start, seconds or hh:mm:ss' }, end: { type: 'string', description: 'end, seconds or hh:mm:ss' }, reencode: { type: 'boolean' }, out: { type: 'string' } }, required: ['path', 'start'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'video_convert',
      description: 'Convert a video or audio file in the work dir to mp4, webm, mp3, wav, m4a or gif.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, to: { type: 'string', description: 'mp4, webm, mp3, wav, m4a or gif' }, out: { type: 'string' } }, required: ['path', 'to'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'video_compress',
      description: 'Shrink a video: lower resolution and a harder encoder setting, or aim at a target size in MB.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, height: { type: 'integer', description: 'max height, default 720' }, crf: { type: 'integer', description: 'quality, higher is smaller, default 28' }, target_mb: { type: 'number', description: 'aim at this many MB instead of a quality setting' }, out: { type: 'string' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'video_shorts',
      description: 'Cut 9:16 vertical clips out of a landscape video, spread across it, centre-cropped to 720x1280.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, count: { type: 'integer', description: 'how many clips, default 3' }, seconds: { type: 'integer', description: 'length of each, default 15' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'burn_subtitles',
      description: 'Burn a .srt subtitle file into a video so the text is part of the picture.',
      parameters: { type: 'object', properties: { path: { type: 'string' }, subtitles: { type: 'string', description: 'the .srt in the work dir' }, style: { type: 'string', description: 'force_style, e.g. FontSize=24,Outline=2' }, out: { type: 'string' } }, required: ['path', 'subtitles'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'screen_record',
      description: 'Record the hub browser session to an mp4 for a few seconds (frames of the live page, muxed by ffmpeg). Records what the page is showing, 1280x720.',
      parameters: { type: 'object', properties: { seconds: { type: 'integer', description: 'how long, default 10, max 60' }, url: { type: 'string', description: 'open this page first' }, quality: { type: 'integer', description: 'jpeg quality 40-90, default 70' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'film_assemble',
      description: 'Join several clips from the work dir into one film in the order given, normalising size and frame rate, with an optional audio track. Reports the real duration, resolution and size.',
      parameters: { type: 'object', properties: { clips: { type: 'array', items: { type: 'string' }, description: 'video files in the work dir, in order (two or more)' }, audio: { type: 'string', description: 'optional audio file in the work dir for the soundtrack' }, out: { type: 'string', description: 'output path in the work dir' }, width: { type: 'integer', description: 'canvas width, default 1280' }, height: { type: 'integer', description: 'canvas height, default 720' }, fps: { type: 'integer', description: 'frame rate, default 30' } }, required: ['clips'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'image_resize',
      description: 'Resize a picture in the work dir with ffmpeg: width, height, or max for the longest side, keeping the aspect ratio unless both are given. Reports the real before and after size.',
      parameters: { type: 'object', properties: { path: { type: 'string', description: 'image in the work dir (jpg, png, webp, bmp)' }, width: { type: 'integer', description: 'target width in pixels' }, height: { type: 'integer', description: 'target height in pixels' }, max: { type: 'integer', description: 'longest side in pixels' }, quality: { type: 'integer', description: 'jpeg/webp quality 1-100, default 82' }, out: { type: 'string', description: 'output path in the work dir' } }, required: ['path'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'make_sound',
      description: 'Make a short sound effect with ffmpeg: ding, beep, chime, thud, click, whoosh or riser. Tones and shaped noise, not a sample library.',
      parameters: { type: 'object', properties: { kind: { type: 'string', description: 'ding, beep, chime, thud, click, whoosh or riser' }, seconds: { type: 'number', description: 'length, default 0.6, max 10' }, out: { type: 'string' } }, required: ['kind'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'add_sound_to_video',
      description: 'Mix a sound file into a video at a chosen second, keeping the original audio.',
      parameters: { type: 'object', properties: { video: { type: 'string' }, sound: { type: 'string' }, at: { type: 'number', description: 'second to place it at' }, volume: { type: 'number', description: 'default 0.8' }, out: { type: 'string' } }, required: ['video', 'sound'] },
    },
  },
];
export const MEDIA_EDIT_TOOL_NAMES = new Set(['video_trim', 'video_convert', 'video_compress', 'video_shorts', 'burn_subtitles', 'screen_record', 'film_assemble', 'image_resize', 'make_sound', 'add_sound_to_video']);
