// The nine menu commands that need a model: run each one for real, through the actual command, with
// whatever provider keys this box has. No stubs, no stand-in replies.
//
// Run it on a box that has keys (the live box does):  node test/live-model-calls.mjs
// With no key it prints BLOCKED for every command and exits 0, because "no key here" is a fact about
// the box, not a failure of the command. With keys, any command that does not produce real work fails
// the run.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-live-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = path.join(tmp, 'work');
process.env.HUB_SKILL_NUDGE = '0';
fs.mkdirSync(process.env.HUB_WORK, { recursive: true });

const providers = await import('../providers.js');
try { providers.registerBuiltins(); } catch (e) { console.log('key load failed: ' + e.message); }
const router = await import('../router.js');
const M = await import('../commands.js');
const skills = await import('../skills.js');

const ready = router.activeProviders().map((p) => p.id);
console.log('providers with a key on this box: ' + (ready.length ? ready.join(', ') : 'none'));

const root = process.env.HUB_WORK;
const sess = { key: 'admin', role: 'admin', root, messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'aapne kaha tha deploy se pehle suite chalao' }, { role: 'assistant', content: 'haan, pehle suite, phir deploy' }, { role: 'user', content: 'kal ka brief 9 baje bhejo' }, { role: 'assistant', content: 'theek hai' }] };
const ctx = {
  session: sess, key: 'admin', chatId: 1, role: 'admin', root,
  send() {}, resetSession(s) { s.messages = [s.messages[0]]; },
  jobs: () => [], startBg: () => ({ id: 1 }), stop: () => false, discardStuck() {},
  runAgent: async (task) => {
    const agent = await import('../agent.js');
    return agent.runAgent(task, { root, maxSteps: 4 });
  },
};

const cases = [
  ['/btw 12 aur 9 ka jod kitna hai', /13|21|theek|hai/i],
  ['/plan ek chhota static site deploy karna hai', /#|\d\./],
  ['/moa sabse sasta free host kaunsa hai', /.{40,}/],
  ['/compress 1', /chhota kar diya/],
  ['/refine', /Yaad me daala|pakki baat nahi|already|naya nahi/i],
  ['/review kya ye theek hai', /.{20,}/],
  ['/learn live-check | deploy se pehle kya check karna hai', /ban gayi|nahi likhi/],
  ['/init livecheck', /project rules|nahi likhe/],
  ['/suggestions', /suggest|automation/i],
];

if (!ready.length) {
  for (const [line] of cases) console.log('  BLOCKED ' + line.split(' ')[0] + ' - no provider has a key in this environment, so no real call can be made');
  console.log('\nBLOCKED: ' + cases.length + ' commands need a live provider call. Run this same file on the live box, where the keys are.');
  process.exit(0);
}

let bad = 0;
for (const [line, shape] of cases) {
  const out = await M.runCommand(line, ctx);
  const text = String(out || '');
  const refusal = /nahi bana|nahi hua|nahi likh|khali jawab|khali aaye|error in \//i.test(text) && !/nahi likhi|nahi likhe/.test(text);
  if (!text || refusal || !shape.test(text)) { bad++; console.log('  FAIL ' + line.split(' ')[0] + ' -> ' + text.slice(0, 160)); continue; }
  console.log('  ok   ' + line.split(' ')[0] + ' -> ' + text.slice(0, 90).replace(/\n/g, ' '));
}
if (!skills.listSkills().some((s) => s.name === 'live-check')) { bad++; console.log('  FAIL /learn did not leave a skill on disk'); }
if (!fs.existsSync(path.join(process.env.HUB_DATA, 'rules', 'livecheck.md'))) { bad++; console.log('  FAIL /init did not leave a rules file on disk'); }
console.log(bad ? '\n' + bad + ' of ' + cases.length + ' commands did not produce real work' : '\nall ' + cases.length + ' commands produced real work through a live provider');
process.exit(bad ? 1 : 0);
