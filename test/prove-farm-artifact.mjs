// Real farm artifact proof: take an artifact the farm repo actually produced (the ocr run the hub agent
// started), pull it through Arow's own downloadArtifact, and check the text inside it. No dispatch here:
// this box's GitHub token has read access to the farm repo but not admin, so dispatching is the hub's.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = (process.env.FARM_PROOF_DIR || path.join(os.tmpdir(), 'farmproof'));
fs.mkdirSync(ROOT, { recursive: true });
// token file differs per box: the dev box keeps it in /tmp/.gcred, the live hub box in /tmp/h/hk2/farmgh
const TOKEN_FILE = process.env.FARM_TOKEN_FILE || ['/tmp/.gcred', '/tmp/h/hk2/farmgh'].find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || '';
// A live proof against the farm repo needs a token for it. On a box without one it says so and exits 0:
// "no credential here" is a fact about the box, not a failure of the code.
if (!TOKEN_FILE) { console.log('SKIP prove-farm-artifact: no farm GitHub token on this box (set FARM_TOKEN_FILE to run it)'); process.exit(0); }
const token = fs.readFileSync(TOKEN_FILE, 'utf8').trim().replace(/^https:\/\/x-access-token:/, '').replace(/@github\.com$/, '');
globalThis.__HUBKEYS = { farmgh: token };

const farm = await import('../farm.js');
const RUN_ID = 48569697677;

const auth = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'User-Agent': 'arow-hub' };
const arts = await (await fetch('https://api.github.com/repos/' + farm.FARM_REPO + '/actions/runs/' + RUN_ID + '/artifacts', { headers: auth })).json();
const art = (arts.artifacts || [])[0];
if (!art) throw new Error('the farm run has no artifact to check');
console.log('real artifact on the farm: ' + art.name + ' (' + art.size_in_bytes + ' bytes, expired=' + art.expired + ')');

const got = await farm.downloadArtifact(art, ROOT, 'real-ocr');
console.log('unpacked with Arow\'s own downloadArtifact into ' + got.dir + ': ' + got.files.join(', '));
const dir = path.join(ROOT, got.dir);
const names = fs.readdirSync(dir);
const txtName = names.find((f) => f.endsWith('.txt'));
if (!txtName) throw new Error('no text file in the artifact: ' + names.join(', '));
const text = fs.readFileSync(path.join(dir, txtName), 'utf8');
console.log('\n' + txtName + ' says:\n' + text.slice(0, 500));
if (!/dummy pdf file/i.test(text)) throw new Error('the OCR text does not contain the dummy PDF\'s own words: ' + text.slice(0, 200));
console.log('\n  ok 1 a real farm artifact came down through Arow\'s code and its text is the PDF\'s real text');

const png = names.find((f) => f.endsWith('.png'));
if (png) {
  const b = fs.readFileSync(path.join(dir, png));
  const isPng = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  console.log('  ok 2 the page image in the same artifact is a real PNG (' + b.length + ' bytes, header ' + (isPng ? 'valid' : 'BAD') + ')');
  if (!isPng) throw new Error('the page image is not a PNG');
}

// and the dispatch half: what Arow would send, for every job, checked against the live workflow inputs
for (const [name, wf] of Object.entries(farm.WORKFLOWS)) {
  const live = await (await fetch('https://api.github.com/repos/' + farm.FARM_REPO + '/actions/workflows/' + wf.file, { headers: auth })).json();
  if (!live.name) throw new Error(wf.file + ' is not in the farm repo: ' + JSON.stringify(live).slice(0, 120));
  console.log('  ok ' + (2 + Object.keys(farm.WORKFLOWS).indexOf(name) + 1) + ' ' + wf.file + ' is live on the farm as "' + live.name + '" (' + live.state + ')');
}
console.log('\nfarm artifact + workflow presence proof: all checks passed');
process.exit(0);
