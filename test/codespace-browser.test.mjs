// The Codespace browser host: the container definition, the stack scripts, OCR, the DOM monitor and the
// challenge handoff. Everything here runs without a Codespace and without a browser; the parts that need
// a real Chrome live in codespace/selftest.mjs, which is meant to be run inside the Codespace.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { detectChallenge, pauseForHuman, resumeNote, describePause } from '../codespace/challenge.mjs';
import { ocrBuffer, parseClip } from '../codespace/ocr.mjs';
import { attachMonitor, describeEvent } from '../codespace/dommon.mjs';

let n = 0;
const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };
const root = path.resolve(new URL('..', import.meta.url).pathname);
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// 1-4: the container definition
const dev = JSON.parse(read('.devcontainer/devcontainer.json'));
assert.equal(typeof dev.image, 'string'); ok('devcontainer.json parses and names an image');
assert.match(dev.postCreateCommand, /post-create\.sh/); ok('postCreateCommand installs the stack');
assert.ok(dev.forwardPorts.includes(6080)); ok('the live view port is forwarded');
assert.equal(dev.hostRequirements.cpus, 2); ok('it asks for the 2-core machine, not a bigger one');
assert.equal(dev.portsAttributes['6080'].onAutoForward, 'notify'); ok('the live view port announces itself');
assert.equal(dev.containerEnv.DISPLAY, ':1'); ok('the container exports the display the stack creates');

// 5-8: the scripts are real bash and do the work they claim
for (const f of ['.devcontainer/post-create.sh', '.devcontainer/start-stack.sh', 'scripts/codespace-bootstrap.sh']) {
  assert.ok(fs.existsSync(path.join(root, f)), f + ' is missing');
  execFileSync('bash', ['-n', path.join(root, f)], { stdio: 'pipe' });
  assert.ok(fs.statSync(path.join(root, f)).mode & 0o100, f + ' is not executable');
}
ok('all three scripts are executable and parse as bash');
const stack = read('.devcontainer/start-stack.sh');
for (const bin of ['Xvfb', 'x11vnc', 'websockify']) assert.ok(new RegExp(bin).test(stack), bin + ' is not started');
ok('the stack starts Xvfb, x11vnc and the noVNC bridge');
assert.match(stack, /-localhost/); ok('x11vnc is reachable only from inside the container');
assert.match(read('scripts/codespace-bootstrap.sh'), /apt-get install/); ok('the bootstrap script installs what is missing');

// 9-15: challenge detection is structure only
assert.equal(detectChallenge('<div class="cf-turnstile" data-sitekey="k"></div>').kind, 'turnstile'); ok('turnstile container');
assert.equal(detectChallenge('<div class="g-recaptcha" data-sitekey="k"></div>').kind, 'recaptcha'); ok('recaptcha container');
assert.equal(detectChallenge('<iframe src="https://hcaptcha.com/1/api.js"></iframe>').kind, 'hcaptcha'); ok('hcaptcha frame');
assert.equal(detectChallenge('<div id="arkose"></div>').kind, 'funcaptcha'); ok('funcaptcha container');
assert.equal(detectChallenge('<form><h1>Sign in</h1><label>Password</label><input type="password"></form>'), null); ok('a normal sign-in page is not a challenge');
assert.equal(detectChallenge('<p>This article explains what a CAPTCHA is and why sites use one.</p>'), null); ok('an article about captchas is not a challenge');
assert.equal(detectChallenge(''), null); ok('empty markup is not a challenge');

// 16-19: the boundary. This path detects and hands over; it never solves.
const src = read('codespace/challenge.mjs');
assert.ok(!/from\s+['"][^'"]*captcha\.js['"]/.test(src), 'challenge.mjs imports captcha.js'); ok('challenge.mjs does not import captcha.js');
assert.ok(!/\.click\s*\(/.test(src) && !/mouse\s*\./.test(src) && !/type\s*\(/.test(src), 'challenge.mjs drives the page'); ok('challenge.mjs never clicks, types or moves the mouse');
// comments talk about what the file refuses to do, so the code is what gets checked
const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
assert.ok(!/ocrPage|readAnswer|describe_image|visionModel|solveIt|solveChallenge/i.test(code), 'challenge.mjs reads the challenge'); ok('challenge.mjs has no vision or answer reading in its code');
assert.ok(/captcha\.js/.test(src) && /left exactly as it is/.test(src)); ok('the file says where the solver code is and that it is not used');

// 20-23: the pause writes a checkpoint in the hub's shape and resumes when the challenge goes
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'codespace-cp-'));
const fakePage = ({ clearsAfter = 1, kind = 'turnstile' } = {}) => {
  let polls = 0;
  const page = {
    calls: { evaluate: 0, click: 0, mouse: 0 },
    url: () => 'https://example.test/signin',
    title: async () => 'Sign in',
    evaluate: async (...args) => {
      page.calls.evaluate++;
      if (args.length < 2) return [];                       // the iframe listing
      polls++;
      if (polls > clearsAfter) return null;                  // he cleared it
      return { kind, selector: '.cf-turnstile', box: { x: 10, y: 10, width: 300, height: 65 }, laidOut: true };
    },
    click: async () => { page.calls.click++; },
  };
  return page;
};
const page1 = fakePage({ clearsAfter: 1 });
const r1 = await pauseForHuman(page1, { step: 4, last: 'clicked Sign in', out: 'a challenge appeared', timeoutMs: 5000, pollMs: 5, dataDir: tmp, onPause: () => {}, log: () => {} });
assert.equal(r1.resumed, true); ok('a challenge stops the run and it resumes once the page is clear');
assert.equal(r1.kind, 'turnstile'); ok('the pause names the kind of challenge');
assert.ok(r1.checkpoint && r1.checkpoint.file && fs.existsSync(r1.checkpoint.file)); ok('the pause writes a checkpoint file');
const cp = JSON.parse(fs.readFileSync(r1.checkpoint.file, 'utf8'));
for (const k of ['step', 'last', 'out', 'kind', 'url', 'liveUrl']) assert.ok(k in cp, 'checkpoint has no ' + k);
assert.equal(cp.step, 4); assert.equal(cp.paused, false); assert.equal(cp.resumed, true);
ok('the checkpoint carries step, last, out, kind, url and the live link, and records the resume');
assert.equal(page1.calls.click, 0); ok('nothing clicked the widget while it waited');

// 24-26: a challenge that never clears parks the run instead of guessing
const page2 = fakePage({ clearsAfter: 999 });
const r2 = await pauseForHuman(page2, { timeoutMs: 60, pollMs: 5, dataDir: tmp, onPause: () => {}, log: () => {} });
assert.equal(r2.resumed, false);
assert.match(r2.reason, /still on the page after/); ok('a challenge that stays parks the run with a reason');
const cp2 = JSON.parse(fs.readFileSync(r2.checkpoint.file, 'utf8'));
assert.equal(cp2.paused, true); ok('the parked checkpoint is marked paused');
assert.match(resumeNote(cp2), /^\[resume\]/); assert.match(resumeNote(cp2), /cleared the challenge himself|Continue the SAME task/); ok('the resume note comes out in the hub shape');
assert.match(describePause(r2), /still there after/); ok('the pause describes itself for a log line');

// 27-30: OCR reads an image, and the helper parses a clip
const png = Buffer.from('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', 'base64');
let tess = true;
try { execFileSync(process.env.HUB_TESSERACT || 'tesseract', ['--version'], { stdio: 'pipe' }); } catch { tess = false; }
if (tess) {
  const r = await ocrBuffer(png, { psm: 7 });
  assert.ok(!r.reason, 'ocr failed: ' + r.reason);
  assert.match(r.text, /OCRCHECK/i);
  assert.ok(r.chars >= 8);
  ok('tesseract reads a fixture image through the OCR helper (' + r.text.trim() + ')');
} else {
  ok('tesseract is not installed here, so the OCR read is skipped (it runs in the Codespace)');
}
const empty = await ocrBuffer(Buffer.alloc(0));
assert.match(empty.reason, /empty/); ok('an empty image is refused by name, not guessed at');
assert.deepEqual(parseClip('10,20,300,65'), { x: 10, y: 20, width: 300, height: 65 }); ok('a clip argument is parsed');
assert.equal(parseClip('nope'), null); ok('a bad clip argument is refused');

// 31-33: the DOM monitor attaches to a page object, reports, and stops cleanly
const stub = {
  listeners: {},
  on(ev, fn) { this.listeners[ev] = fn; },
  off(ev) { delete this.listeners[ev]; },
  exposeFunction: async () => {},
  evaluate: async () => 'installed',
  createCDPSession: async () => { throw new Error('no cdp in this stub'); },
  url: () => 'https://example.test/',
};
const seen = [];
const mon = attachMonitor(stub, { onEvent: (e) => seen.push(e), pollMs: 100000 });
await mon.ready;
assert.ok(seen.some((e) => e.kind === 'monitor')); ok('the monitor announces itself when it attaches');
assert.match(describeEvent(seen[0]), /monitoring/); ok('an event describes itself for a log line');
mon.stop();
assert.ok(seen.some((e) => e.kind === 'monitor-stopped')); ok('stop() reports that it stopped');
assert.equal(stub.listeners.dialog, undefined); ok('stop() removes its dialog listener');
assert.match(describeEvent({ kind: 'challenge', url: 'https://x.test/', detail: { challengeKind: 'turnstile' } }), /turnstile challenge appeared/); ok('a challenge event reads correctly');

console.log('\n' + n + ' checks passed');
