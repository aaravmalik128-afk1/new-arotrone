// Skill bundles and the Slack signature. The guards matter more than the happy path: a bundle must
// not be able to write outside a skill directory, carry a secret, or overwrite a skill by accident,
// and the Slack endpoint must refuse a request that is unsigned, forged, or replayed later.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-'));
process.env.HUB_DATA = dir;
const B = await import('../skillbundle.js');
const S = await import('../slackapp.js');
const SK = await import('../skills.js');

let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok', name); } catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; } };

const mk = (name, body) => { const d = path.join(dir, 'skills', name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, 'SKILL.md'), body); };

mk('alpha', '---\nname: alpha\ndescription: first\n---\nAlpha body\n');
fs.mkdirSync(path.join(dir, 'skills', 'alpha', 'references'), { recursive: true });
fs.writeFileSync(path.join(dir, 'skills', 'alpha', 'references', 'note.md'), 'ref text\n');
mk('beta', '---\nname: beta\ndescription: second\n---\nBeta body\n');

t('export carries SKILL.md and the reference file', () => {
  const b = B.exportBundle({ name: 'demo', skills: ['alpha'] });
  assert.equal(b.format, 'arow-skill-bundle');
  assert.equal(b.skills.length, 1);
  assert.deepEqual(Object.keys(b.skills[0].files).sort(), ['SKILL.md', 'references/note.md']);
});

t('export of a skill that does not exist is an error, not an empty bundle', () => {
  assert.throws(() => B.exportBundle({ name: 'x', skills: ['nope'] }), /no such skill/);
});

t('export with no skills named is refused', () => {
  assert.throws(() => B.exportBundle({ name: 'x', skills: [] }), /at least one/);
});

t('a clean bundle checks clean', () => {
  assert.deepEqual(B.checkBundle(B.exportBundle({ name: 'demo', skills: ['alpha', 'beta'] })), []);
});

t('a path that escapes the skill directory is refused', () => {
  const b = B.exportBundle({ name: 'demo', skills: ['alpha'] });
  b.skills[0].files['../../../etc/passwd'] = 'x';
  assert.ok(B.checkBundle(b).some((x) => /not allowed/.test(x)));
});

t('a secret inside a bundled file is refused', () => {
  const b = B.exportBundle({ name: 'demo', skills: ['alpha'] });
  b.skills[0].files['SKILL.md'] += '\napi_key = sk-or-v1-abcdefghijklmnop\n';
  assert.ok(B.checkBundle(b).some((x) => /secret/.test(x)));
});

t('a bad skill name is refused', () => {
  const b = B.exportBundle({ name: 'demo', skills: ['alpha'] });
  b.skills[0].name = 'Bad Name!';
  assert.ok(B.checkBundle(b).some((x) => /bad skill name/.test(x)));
});

t('install refuses a dirty bundle instead of writing part of it', () => {
  const b = B.exportBundle({ name: 'demo', skills: ['alpha'] });
  b.skills[0].files['../../evil.md'] = 'x';
  const r = B.installBundle(b);
  assert.ok(r.error, 'expected an error');
  assert.ok(!fs.existsSync(path.join(dir, 'evil.md')));
});

t('install does not overwrite an existing skill unless asked', () => {
  const b = B.exportBundle({ name: 'demo', skills: ['alpha'] });
  b.skills[0].files['SKILL.md'] = '---\nname: alpha\ndescription: changed\n---\nChanged\n';
  const r1 = B.installBundle(b);
  assert.deepEqual(r1.skipped, ['alpha']);
  assert.ok(fs.readFileSync(path.join(dir, 'skills', 'alpha', 'SKILL.md'), 'utf8').includes('Alpha body'));
  const r2 = B.installBundle(b, { overwrite: true });
  assert.deepEqual(r2.installed, ['alpha']);
  assert.ok(fs.readFileSync(path.join(dir, 'skills', 'alpha', 'SKILL.md'), 'utf8').includes('Changed'));
});

t('an installed bundle shows up in the skill library', () => {
  const b = B.exportBundle({ name: 'demo', skills: ['beta'] });
  b.skills[0].name = 'gamma';
  b.skills[0].files['SKILL.md'] = '---\nname: gamma\ndescription: third\n---\nGamma body\n';
  assert.deepEqual(B.installBundle(b).installed, ['gamma']);
  assert.ok(SK.listSkills().some((s) => s.name === 'gamma'));
});

t('the slack manifest points the app at this hub and asks for the scopes it uses', () => {
  const m = S.manifest({ requestUrl: 'http://hub.example:1/' });
  assert.equal(m.settings.event_subscriptions.request_url, 'http://hub.example:1/api/slack/events');
  assert.ok(m.oauth_config.scopes.bot.includes('chat:write'));
  assert.equal(m.features.slash_commands[0].command, '/arow');
});

t('a signed request verifies', () => {
  const raw = '{"type":"url_verification","challenge":"abc"}';
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = 'v0=' + crypto.createHmac('sha256', S.secret()).update('v0:' + ts + ':' + raw).digest('hex');
  assert.equal(S.verify({ raw, timestamp: ts, signature: sig }).ok, true);
});

t('an unsigned request is refused', () => {
  assert.equal(S.verify({ raw: '{}', timestamp: '', signature: '' }).ok, false);
});

t('a forged signature is refused', () => {
  const ts = String(Math.floor(Date.now() / 1000));
  assert.equal(S.verify({ raw: '{}', timestamp: ts, signature: 'v0=deadbeef' }).ok, false);
});

t('a signature made with the wrong secret is refused', () => {
  const raw = '{}'; const ts = String(Math.floor(Date.now() / 1000));
  const sig = 'v0=' + crypto.createHmac('sha256', 'not-the-secret').update('v0:' + ts + ':' + raw).digest('hex');
  assert.equal(S.verify({ raw, timestamp: ts, signature: sig }).ok, false);
});

t('an old signed request is refused even with a valid signature', () => {
  const raw = '{}'; const ts = String(Math.floor(Date.now() / 1000) - 3600);
  const sig = 'v0=' + crypto.createHmac('sha256', S.secret()).update('v0:' + ts + ':' + raw).digest('hex');
  assert.equal(S.verify({ raw, timestamp: ts, signature: sig }).ok, false);
});

t('only url_verification gets a challenge echoed', () => {
  assert.equal(S.challenge({ type: 'url_verification', challenge: 'abc' }), 'abc');
  assert.equal(S.challenge({ type: 'event_callback', challenge: 'abc' }), null);
});

console.log(pass + ' passed');
