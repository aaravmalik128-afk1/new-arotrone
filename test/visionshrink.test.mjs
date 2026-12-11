// A vision request must fit under the provider's body cap. A phone photo does not, so it is shrunk
// first with ffmpeg instead of being refused. This test builds a real 2000x1500 noisy JPEG (big on
// purpose: noise does not compress) and checks the shrink actually lands under the cap.
import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { shrinkForVision, VISION_MAX_BYTES } from '../tools3.js';

// ffmpeg is an optional requirement of the hub (see README): a box without it skips this file. The checks
// below are the real ones and CI installs ffmpeg so they always run there.
if (spawnSync('ffmpeg', ['-version']).status !== 0) { console.log('SKIP visionshrink: ffmpeg is not runnable on this box'); process.exit(0); }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vistest-'));
const big = path.join(dir, 'big.jpg');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=2000x1500,noise=alls=90:allf=t', '-frames:v', '1', '-q:v', '2', big]);
const buf = fs.readFileSync(big);
let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok', pass, m); };

ok(buf.length > VISION_MAX_BYTES, 'the test image starts over the cap (' + Math.round(buf.length / 1024) + ' KB)');
const s = shrinkForVision(buf, 'image/jpeg');
ok(s.shrunk === true, 'it reports that it shrank the image');
ok(s.buf.length <= VISION_MAX_BYTES, 'the shrunk image is under the cap (' + Math.round(s.buf.length / 1024) + ' KB)');
ok(s.mime === 'image/jpeg', 'the shrunk image is a jpeg');
ok(s.buf.length > 2000, 'the shrunk image is still a real picture, not an empty buffer');
const small = Buffer.from(buf.subarray(0, 1000));
const t = shrinkForVision(small, 'image/png');
ok(t.shrunk === false && t.buf.length === 1000, 'a small image is passed through untouched');
console.log('visionshrink:', pass, 'checks passed');
