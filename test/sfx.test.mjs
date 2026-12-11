// Sound effects: real ffmpeg makes the audio, and the result is checked with ffmpeg itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { makeSound, addSoundToVideo, SFX_KINDS } from '../mediaedit.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sfx-work-'));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sfx-data-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = root;

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);
// ffmpeg prints the stream list on stderr and exits 1 without an output, so read stderr directly
const probe = (f) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-i', f], { encoding: 'utf8' }); return String(r.stderr || ''); };
// ffmpeg is an optional requirement of the hub (see README): a box without it skips this file. The checks
// below are the real ones and CI installs ffmpeg so they always run there.
if (spawnSync('ffmpeg', ['-version']).status !== 0) { console.log('SKIP sfx: ffmpeg is not runnable on this box'); process.exit(0); }

// 1. every kind the tool advertises can actually be made
assert.equal(SFX_KINDS.length, 7);
for (const kind of SFX_KINDS) {
  const out = await makeSound(root, { kind, seconds: 0.4, out: kind + '.m4a' });
  assert.match(out, /^wrote /, kind + ' should be written: ' + out);
  const f = path.join(root, kind + '.m4a');
  assert.ok(fs.statSync(f).size > 500, kind + ' should not be an empty file');
}
ok('all seven sound kinds are generated as real audio files');

// 2. the file ffmpeg wrote really is audio of about the length asked for
const info = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path.join(root, 'ding.m4a')], { encoding: 'utf8' }).trim();
assert.ok(Number(info) > 0.3 && Number(info) < 0.6, 'ding should be about 0.4s, got ' + info);
ok('the generated sound has the length it was asked for (' + Number(info).toFixed(2) + 's)');

// 3. an unknown kind is refused by name, and nothing is written
const bad = await makeSound(root, { kind: 'explosion' });
assert.match(bad, /unknown sound "explosion"/);
assert.match(bad, /ding, beep, chime, thud, click, whoosh, riser/);
ok('an unknown sound is refused with the list of real ones');

// 4. a sound is mixed into a video at a second, and the video keeps its video stream
const vid = path.join(root, 'clip.mp4');
execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x120:rate=10:duration=2',
  '-f', 'lavfi', '-i', 'sine=frequency=300:duration=2', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac', '-shortest', '-y', vid]);
const mixed = await addSoundToVideo(root, { video: 'clip.mp4', sound: 'ding.m4a', at: 0.5, volume: 1, out: 'mixed.mp4' });
assert.match(mixed, /^wrote mixed\.mp4 with ding\.m4a at 0\.5s/);
assert.ok(fs.statSync(path.join(root, 'mixed.mp4')).size > 1000);
const streams = probe(path.join(root, 'mixed.mp4'));
assert.match(streams, /Video: h264/);
assert.match(streams, /Audio: aac/);
ok('a sound is mixed into a video and the result still has both streams');

// 5. missing inputs are named instead of failing inside ffmpeg
assert.match(await addSoundToVideo(root, { video: 'nope.mp4', sound: 'ding.m4a' }), /no such video in the work dir/);
assert.match(await addSoundToVideo(root, { video: 'clip.mp4', sound: 'nope.m4a' }), /no such sound in the work dir/);
ok('a missing video or sound is named before ffmpeg runs');

console.log('sfx: ' + n + ' checks passed');
