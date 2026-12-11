// The transcript reader and the notes pipeline. The guards: an empty or turn-less transcript must never
// reach the model (no invented meeting), a file outside the work dir is refused, and the notes file only
// exists when a model actually answered.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
const M = await import('../meetingnotes.js');

let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('ok', name); } catch (e) { console.log('FAIL', name, e.message); process.exitCode = 1; } };

const VTT = `WEBVTT

00:00:01.000 --> 00:00:04.000
<v Aarav Malik>Aarav Malik</v>We need the deploy before Friday.

00:00:04.000 --> 00:00:07.000
<v Priya>Priya</v>I will take the database migration.

00:00:07.000 --> 00:00:09.000
<v Priya>Priya</v>It should take a day.

00:00:09.000 --> 00:00:11.000
Aarav Malik: Do we have the staging credentials?
`;

const SRT = `1
00:00:01,000 --> 00:00:03,000
Aarav: Ship it on Friday.

2
00:00:03,000 --> 00:00:05,000
Priya: I will write the rollback plan.
`;

await t('a Teams VTT gives real turns with their speakers', () => {
  const r = M.parseTranscript(VTT);
  assert.equal(r.format, 'vtt');
  assert.equal(r.turns.length, 3, 'consecutive cues from one speaker merge');
  assert.equal(r.turns[0].speaker, 'Aarav Malik');
  assert.match(r.turns[0].text, /deploy before Friday/);
  assert.equal(r.turns[1].speaker, 'Priya');
  assert.match(r.turns[1].text, /database migration/);
});

await t('the speaker name is not left inside the text', () => {
  const r = M.parseTranscript(VTT);
  assert.ok(!/^Aarav Malik\b/.test(r.turns[0].text));
});

await t('an SRT is read too', () => {
  const r = M.parseTranscript(SRT);
  assert.equal(r.format, 'srt');
  assert.equal(r.turns.length, 2);
  assert.equal(r.turns[1].speaker, 'Priya');
});

await t('plain "Name: text" lines are read', () => {
  const r = M.parseTranscript('Aarav: hello\nPriya: hi there\n');
  assert.equal(r.turns.length, 2);
  assert.equal(r.turns[0].speaker, 'Aarav');
});

await t('a transcript with no turns is an error, and the model is never called', async () => {
  let called = 0;
  await assert.rejects(() => M.notes({ text: 'WEBVTT\n\n', chatFn: async () => { called++; return { message: { content: 'x' } }; } }), /no speaker turns/);
  assert.equal(called, 0, 'the model must not be called for an empty transcript');
});

await t('no transcript at all is an error', async () => {
  await assert.rejects(() => M.notes({ text: '   ' }), /give a transcript/);
});

await t('a file outside the work dir is refused', async () => {
  await assert.rejects(() => M.notes({ file: '../../etc/passwd', workDir: tmp }), /inside the work dir/);
});

await t('the pipeline writes a notes file with the sections asked for', async () => {
  const calls = [];
  const fake = async (msgs, opts) => { calls.push(msgs[1].content.slice(0, 30)); return { message: { content: '## Summary\n- x\n## Decisions\n- none\n## Action items\n- [ ] Priya: migration\n## Open questions\n- none' } }; };
  const r = await M.notes({ text: VTT, title: 'Deploy meeting', workDir: tmp, chatFn: fake, out: 'notes.md' });
  assert.ok(fs.existsSync(r.file));
  const md = fs.readFileSync(r.file, 'utf8');
  assert.match(md, /# Deploy meeting/);
  assert.match(md, /## Action items/);
  assert.match(md, /Priya: migration/);
  assert.equal(calls.length, 2, 'one part call plus one merge call');
  assert.equal(r.turns, 3);
});

await t('when the model says nothing, no notes file is written', async () => {
  const before = fs.readdirSync(tmp).length;
  await assert.rejects(() => M.notes({ text: VTT, workDir: tmp, chatFn: async () => ({ message: { content: '' } }), out: 'empty.md' }), /returned nothing/);
  assert.ok(!fs.existsSync(path.join(tmp, 'empty.md')));
});

await t('a long transcript is split into parts that keep whole turns', () => {
  const turns = Array.from({ length: 200 }, (_, i) => ({ speaker: 'P' + (i % 3), text: 'line number ' + i + ' with some words in it' }));
  const parts = M.chunk(turns, 500);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 700));
});

console.log(pass + ' passed');
