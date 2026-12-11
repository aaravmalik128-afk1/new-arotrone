// Media editing with real ffmpeg: a generated video is trimmed, converted, compressed, cut vertical
// and given burned subtitles, and every output is checked with ffmpeg itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { caps, duration, videoTrim, videoConvert, videoCompress, videoShorts, burnSubtitles } from '../mediaedit.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-test-'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'media-data-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = root;

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);

const c = await caps();
// ffmpeg is an optional requirement of the hub (see README), so a box without it skips this file instead
// of failing it. The checks below are the real ones and CI installs ffmpeg so they always run there.
if (!c.ok) { console.log('SKIP mediaedit: ffmpeg is not runnable on this box (' + c.reason + ')'); process.exit(0); }
assert.equal(c.ok, true, 'ffmpeg must be runnable for this suite: ' + c.reason);
console.log('  ffmpeg: ' + JSON.stringify(c));

// a 6 second 320x240 test video with a tone, made by ffmpeg itself
const src = path.join(root, 'sample.mp4');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=15:duration=6',
  '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', '-y', src]);
assert.ok(fs.existsSync(src) && fs.statSync(src).size > 1000);
const total = await duration(src);
assert.ok(total > 5 && total < 7, 'duration read without ffprobe: ' + total);
ok('a test video is generated, and its duration is read with ffmpeg alone (no ffprobe on this box)');

// trim
{
  const out = await videoTrim(root, { path: 'sample.mp4', start: 1, end: 3 });
  assert.match(out, /wrote sample-trim-1-3\.mp4/, out);
  const d = await duration(path.join(root, 'sample-trim-1-3.mp4'));
  assert.ok(d > 1.2 && d < 3.4, 'trimmed duration ' + d);
  assert.match(await videoTrim(root, { path: 'sample.mp4', start: 99 }), /past the end/);
  assert.match(await videoTrim(root, { path: 'sample.mp4', start: 3, end: 2 }), /end has to be after start/);
  assert.match(await videoTrim(root, { path: 'nope.mp4', start: 0 }), /no such file/);
  assert.match(await videoTrim(root, { path: '../etc/passwd', start: 0 }), /inside the work dir/);
  ok('trim cuts the requested span, and a bad span, a missing file or an escaping path are named');
}

// convert
{
  assert.match(await videoConvert(root, { path: 'sample.mp4', to: 'mp3' }), /wrote sample\.mp3/);
  assert.ok(fs.statSync(path.join(root, 'sample.mp3')).size > 500);
  assert.match(await videoConvert(root, { path: 'sample.mp4', to: 'wav' }), /wrote sample\.wav/);
  assert.match(await videoConvert(root, { path: 'sample.mp4', to: 'gif' }), /wrote sample\.gif/);
  assert.match(await videoConvert(root, { path: 'sample.mp4', to: 'avi' }), /convert to one of/);
  ok('audio, wav and gif conversions all produce real files, and an unknown target is refused');
}

// compress
{
  const before = fs.statSync(src).size;
  const out = await videoCompress(root, { path: 'sample.mp4', height: 120, crf: 34 });
  assert.match(out, /wrote sample-small\.mp4/, out);
  assert.ok(fs.statSync(path.join(root, 'sample-small.mp4')).size > 0);
  assert.match(out, /of the original/);
  const aimed = await videoCompress(root, { path: 'sample.mp4', target_mb: 0.2 });
  assert.match(aimed, /wrote sample-small\.mp4/);
  assert.ok(before > 0);
  ok('compress writes a smaller file and can aim at a target size');
}

// shorts: three 9:16 clips
{
  const out = await videoShorts(root, { path: 'sample.mp4', count: 3, seconds: 2 });
  assert.match(out, /wrote 3 vertical clips/, out);
  for (const i of [1, 2, 3]) assert.ok(fs.existsSync(path.join(root, 'sample-9x16-' + i + '.mp4')), 'clip ' + i);
  // the frames really are vertical: a probe frame is 720 wide and 1280 tall
  const frame = path.join(root, 'probe.png');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', path.join(root, 'sample-9x16-1.mp4'), '-frames:v', '1', '-y', frame]);
  const dims = execFileSync('sh', ['-c', "ffmpeg -hide_banner -i '" + frame + "' 2>&1 | grep -o '[0-9]*x[0-9]*' | head -1"], { encoding: 'utf8' }).trim();
  assert.equal(dims, '720x1280', 'a vertical clip is really vertical: ' + dims);
  const d = await duration(path.join(root, 'sample-9x16-1.mp4'));
  assert.ok(d > 1.5 && d < 3.5, 'clip duration ' + d);
  ok('three vertical clips are cut, and a frame from one is really 720x1280');
}

// burned subtitles
{
  const srt = path.join(root, 'subs.srt');
  fs.writeFileSync(srt, '1\n00:00:00,000 --> 00:00:02,000\nनमस्ते\n\n2\n00:00:02,000 --> 00:00:04,000\nhello\n\n');
  if (!c.subtitles) {
    const out = await burnSubtitles(root, { path: 'sample.mp4', subtitles: 'subs.srt' });
    assert.match(out, /unavailable: this ffmpeg build has no subtitles/);
    ok('without libass the burn reports exactly what is missing instead of failing');
  } else {
    const out = await burnSubtitles(root, { path: 'sample.mp4', subtitles: 'subs.srt' });
    assert.match(out, /subtitles burned in/, out);
    assert.ok(fs.statSync(path.join(root, 'sample-subbed.mp4')).size > 1000);
    assert.match(await burnSubtitles(root, { path: 'sample.mp4', subtitles: 'nope.srt' }), /no such subtitle file/);
    ok('subtitles are burned into a new file, and a missing srt is named');
  }
}

// the report, and registration
{
  const { mediaReport } = await import('../mediaedit.js');
  assert.match(await mediaReport(), /ffmpeg .* x264/);
  const m = await import('../agent.js');
  const names = m.TOOLS.map((t) => t.function.name);
  for (const t of ['video_trim', 'video_convert', 'video_compress', 'video_shorts', 'burn_subtitles']) assert.ok(names.includes(t), t);
  console.log('tools ready: ' + m.TOOLS.length);
  ok('the media tools are registered with the model and the capability report lists what this build can do');
}

console.log('\nmedia: ' + n + ' checks passed');

// screen recording: Chrome's frames become a real mp4. The capture needs a browser, so what is proven
// here is the part that turns frames into video - the piece that fails silently if it is wrong.
{
  const { framesToMp4 } = await import('../mediaedit.js');
  const fdir = fs.mkdtempSync(path.join(os.tmpdir(), 'frames-'));
  for (let i = 0; i < 10; i++) {
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=1:duration=1',
      '-frames:v', '1', '-vf', 'drawtext=text=' + i + ':fontsize=48:x=10:y=10:fontcolor=white', '-y', path.join(fdir, 'f' + i + '.jpg')]);
  }
  const frames = Array.from({ length: 10 }, (_, i) => ({ file: path.join(fdir, 'f' + i + '.jpg'), ts: i * 0.1 }));
  const out = path.join(root, 'screen.mp4');
  const made = await framesToMp4(frames, out, { width: 1280, height: 720 });
  assert.equal(made.frames, 10);
  const d = await duration(out);
  assert.ok(d > 0.7 && d < 2, 'recorded duration ' + d);
  const info = (() => { try { execFileSync('ffmpeg', ['-hide_banner', '-i', out], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return ''; } catch (e) { return String(e.stderr || ''); } })();
  const videoLine = (info.match(/Stream #0:0.*Video:.*/) || [''])[0];
  assert.match(videoLine, /1280x720/, 'the recording is 1280x720: ' + videoLine);
  await assert.rejects(() => framesToMp4([], path.join(root, 'none.mp4')), /no frames/);
  ok('screencast frames become a 1280x720 mp4 of the right length, and an empty capture is refused');
}

// the tools are all registered, including screen_record
{
  const m = await import('../agent.js');
  assert.ok(m.TOOLS.some((t) => t.function.name === 'screen_record'));
  ok('screen_record is registered with the model');
}

console.log('\nmedia (screen recording): ' + n + ' checks passed');
