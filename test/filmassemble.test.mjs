import assert from 'node:assert'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const M = await import('../mediaedit.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'film-'));
const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', ...args], { cwd: root });
try { ff(['-f', 'lavfi', '-i', 'testsrc=size=320x240:duration=2:rate=25', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', 'a.mp4']); }
catch { console.log('filmassemble: skipped (no ffmpeg here)'); process.exit(0); }
ff(['-f', 'lavfi', '-i', 'testsrc2=size=640x360:duration=2:rate=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-y', 'b.mp4']);
ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.5', '-c:a', 'aac', '-y', 'tone.m4a']);
const r = await M.filmAssemble(root, { clips: ['a.mp4', 'b.mp4'], out: 'film.mp4' });
assert.match(r, /assembled 2 clips into film\.mp4 - 4\.0s, 1280x720 at 30 fps, no audio track/, r);
const d1 = await M.duration(path.join(root, 'film.mp4'));
assert.ok(d1 > 3.7 && d1 < 4.4, 'the film is about 4s, got ' + d1);
const r2 = await M.filmAssemble(root, { clips: ['a.mp4', 'b.mp4'], audio: 'tone.m4a', out: 'film-audio.mp4' });
assert.match(r2, /with tone\.m4a as the audio track/, r2);
let probe = '';
try { probe = execFileSync('ffmpeg', ['-hide_banner', '-i', path.join(root, 'film-audio.mp4')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); }
catch (e) { probe = String(e.stderr || ''); }
assert.ok(/Audio: aac/.test(probe) && /Video: h264/.test(probe), 'both streams exist');
assert.match(await M.filmAssemble(root, { clips: ['a.mp4'] }), /give clips/);
assert.match(await M.filmAssemble(root, { clips: ['a.mp4', 'nope.mp4'] }), /no such file in the work dir/);
assert.match(await M.filmAssemble(root, { clips: ['a.mp4', '../escape.mp4'] }), /inside the work dir/);
assert.match(await M.filmAssemble(root, { clips: ['a.mp4', 'b.mp4'], audio: 'nope.m4a' }), /no such audio file/);
console.log('filmassemble ok');
