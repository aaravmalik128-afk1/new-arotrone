import assert from 'node:assert'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-')); fs.mkdirSync(path.join(tmp, 'plugins'), { recursive: true });
process.env.HUB_DATA = tmp; process.env.HUB_WORK = tmp;
const { resultClaim, honestyGuard, jobStartClaim, announcesAction } = await import('../agent.js');
// The exact reply the guard ate: it claims nothing, it only reports the payload it was given.
const eaten = 'Mil gaya bhai. Webhook event aaya hai:\n\nmonitor: shop.example\nstatus: up\ncode: 200\n\nKoi aur kaam hai is par ya bas yehi batana tha?';
assert.equal(resultClaim(eaten), false, 'a greeting must not count as a claim');
assert.equal(honestyGuard(eaten, { toolCalls: 0 }), null, 'the guard must leave that reply alone');
// Ordinary answers, none of them a claim.
for (const s of [
  'Theek hai bhai, sab theek chal raha hai.',
  'Status up hai, koi dikkat nahi dikh rahi.',
  'Namaste! Kya haal hai?',
  'Haan bolo, kya karna hai?',
  'Is turn me maine koi search ya page nahi khola, isliye upar ka koi link maine khud nahi dekha.',
  'Monitor shop.example ka code 200 hai aur status up hai.',
  'Wah, badhiya. Aage batao.',
]) assert.equal(resultClaim(s), false, 'not a claim: ' + s);
// Real claims, the kind the guard exists for.
for (const s of [
  'Maine mail bhej diya hai.',
  'Maine arxiv chala diya aur 2 papers mil gaye.',
  'Form bhar diya hai, submit ho gaya.',
  'Tumhari mail inbox me aa gayi.',
  'Maine page khol diya hai.',
  'Account ban gaya.',
  'Sign in ho gaya, ab dashboard khul gaya hai.',
]) assert.ok(resultClaim(s), 'is a claim: ' + s);
// A real claim with no tool behind it is still replaced.
const bad = honestyGuard('Maine mail bhej diya hai.', { toolCalls: 0 });
assert.match(String(bad), /koi tool nahi chalaya/);
// A real claim with a tool behind it stands.
assert.equal(honestyGuard('Maine mail bhej diya hai.', { toolCalls: 1 }), null);
console.log('guard claims ok');

// A plain answer about things going fine is not a job claim; the old test read "chal raha ... hai" as one
// and replaced the reply with "Main job start nahi kar paya".
assert.equal(jobStartClaim('Sab theek chal raha hai, koi dikkat nahi.'), false);
assert.equal(jobStartClaim('Main thik hoon bhai, sab badhiya chal raha hai.'), false);
assert.equal(jobStartClaim('Koi kaam hai jo karna ho?'), false);
assert.equal(jobStartClaim('Kaam #18735544-2 chal raha hai, 3 steps ho gaye.'), true);
assert.equal(jobStartClaim('Kaam background me shuru kar diya, khatam hone par bataunga.'), true);
assert.equal(jobStartClaim('Main job start nahi kar paya.'), false);
console.log('job claims ok');

// Announcing work that never started is the same lie as claiming it.
const announced = 'webhook_add naam probe2 bana raha hoon.';
assert.ok(announcesAction(announced));
assert.match(String(honestyGuard(announced, { toolCalls: 0 })), /abhi shuru nahi hua/);
assert.equal(honestyGuard(announced, { toolCalls: 2 }), null, 'with a real tool behind it the reply stands');
// Ordinary present-continuous talk must survive untouched.
for (const s2 of [
  'Main chai pi raha hoon, batao kya karna hai.',
  'Sab theek chal raha hai bhai.',
  'Aarav abhi so raha hai.',
  'Main soch raha hoon thoda.',
  'Tum kya kar rahe ho?',
  'Main theek hoon, tum batao.',
]) { assert.equal(announcesAction(s2), false, 'not an announcement: ' + s2); assert.equal(honestyGuard(s2, { toolCalls: 0 }), null, 'left alone: ' + s2); }
// A real announcement with the object in front of the verb is caught.
for (const s3 of ['file bana raha hoon', 'page khol raha hoon', 'job shuru kar raha hoon', 'mail bhej raha hoon']) assert.ok(announcesAction(s3), 'is an announcement: ' + s3);
console.log('announce guard ok');
