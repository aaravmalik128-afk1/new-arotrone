import assert from 'node:assert'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process';
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-'));
const HELPER = new URL('../py/helper.py', import.meta.url).pathname;
const py = (...args) => execFileSync('python3', [HELPER, 'pdf', ...args], { cwd: root, env: { ...process.env, HUB_WORK: root }, encoding: 'utf8' }).trim();
let havePypdf = true;
try { execFileSync('python3', ['-c', 'import pypdf']); } catch { havePypdf = false; }
if (!havePypdf) { console.log('pdftool: skipped (no pypdf here)'); process.exit(0); }
// a real 3-page PDF, written by pypdf itself, so the test needs no fixture file
execFileSync('python3', ['-c', `
from pypdf import PdfWriter
w = PdfWriter()
for i in range(3): w.add_blank_page(width=200, height=300)
w.add_metadata({'/Title': 'three blank pages'})
open('three.pdf','wb').write(b'')
with open('three.pdf','wb') as f: w.write(f)
`], { cwd: root });
assert.ok(fs.statSync(path.join(root, 'three.pdf')).size > 500, 'a real pdf exists');
// info reads the real page count and title
const info = JSON.parse(py('info', 'three.pdf'));
assert.equal(info.pages, 3, JSON.stringify(info));
assert.equal(info.title, 'three blank pages');
assert.equal(info.first_page, '200x300');
// split a range into one file per page
const split = py('split', 'three.pdf', '1-2');
assert.match(split, /split 3 pages into 2 files: split-1\.pdf, split-2\.pdf/, split);
assert.equal(JSON.parse(py('info', 'split-1.pdf')).pages, 1);
assert.equal(JSON.parse(py('info', 'split-2.pdf')).pages, 1);
// merge puts the pages back
const merged = py('merge', 'split-1.pdf', 'split-2.pdf', 'split-1.pdf');
assert.match(merged, /merged 3 files into merged\.pdf, 3 pages/, merged);
assert.equal(JSON.parse(py('info', 'merged.pdf')).pages, 3);
// compress says the real numbers and writes a readable pdf
const comp = py('compress', 'three.pdf');
assert.match(comp, /compressed three\.pdf from \d+ to \d+ bytes \(\d+% smaller\), saved as three-small\.pdf/, comp);
assert.equal(JSON.parse(py('info', 'three-small.pdf')).pages, 3);
// refusals: a bad range, a missing file, an escaping path, an unknown action
assert.match(py('split', 'three.pdf', '9-12'), /ERROR: page range 9-12 is outside 1-3/);
assert.match(py('info', 'nope.pdf'), /no such file|Errno|ERROR/);
assert.match(py('info', '../escape.pdf'), /ERROR: path must stay inside the work dir/);
assert.match(py('wobble', 'three.pdf'), /ERROR: action must be info, split, merge or compress/);
console.log('pdftool ok');
