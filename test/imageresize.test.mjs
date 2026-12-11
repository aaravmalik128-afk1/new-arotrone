import assert from 'node:assert'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const M = await import('../mediaedit.js');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'img-'));
// a real 640x480 jpeg made by ffmpeg, so the test never depends on a checked-in picture
try { execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x480:duration=1', '-frames:v', '1', '-y', path.join(root, 'pic.jpg')]); }
catch { console.log('imageresize: skipped (no ffmpeg here)'); process.exit(0); }
assert.ok(fs.statSync(path.join(root, 'pic.jpg')).size > 1000, 'a real jpeg was made');
// by width: the height follows, so the aspect ratio survives
const byW = await M.imageResize(root, { path: 'pic.jpg', width: 320 });
assert.match(byW, /resized 640x480 -> 320x240/, byW);
assert.ok(fs.existsSync(path.join(root, 'pic-resized.jpg')));
// by max: the longest side, again keeping the ratio
const byMax = await M.imageResize(root, { path: 'pic.jpg', max: 160, out: 'small.jpg' });
assert.match(byMax, /resized 640x480 -> 160x120/, byMax);
// exact both
const both = await M.imageResize(root, { path: 'pic.jpg', width: 200, height: 200, out: 'square.jpg' });
assert.match(both, /resized 640x480 -> 200x200/, both);
// refusals: nothing to do, a wild size, a non-image, and a path outside the work dir
assert.match(await M.imageResize(root, { path: 'pic.jpg' }), /nothing to resize/);
assert.match(await M.imageResize(root, { path: 'pic.jpg', width: 99999 }), /between 8 and 8000/);
fs.writeFileSync(path.join(root, 'notes.txt'), 'not a picture');
assert.match(await M.imageResize(root, { path: 'notes.txt', width: 100 }), /is not one of them/);
fs.writeFileSync(path.join(root, 'fake.jpg'), 'this is not a picture');
assert.match(await M.imageResize(root, { path: 'fake.jpg', width: 100 }), /no image in fake.jpg/);
assert.match(await M.imageResize(root, { path: '../escape.jpg', width: 100 }), /inside the work dir/);
console.log('imageresize ok');
