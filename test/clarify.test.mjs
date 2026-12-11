// clarify and manage_catalog, and the chat rendering of a clarify question.
// Run: node test/clarify.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert';

process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-clarify-data-'));
process.env.HUB_WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'arow-clarify-work-'));
globalThis.__HUBKEYS = { nvidia: 'k', groq: 'k2' };

await import('../router.js'); // registers the built-in providers, as the hub does at boot
const cl = await import('../clarify.js');
const cat = await import('../catalog.js');
let n = 0;
const ok = (m) => console.log('  ok ' + ++n + ' - ' + m);

// ---- clarify ----
const session = {};
let out = cl.clarifyTool({ question: 'Kaunsa format chahiye?', options: ['PDF', 'DOCX'] }, session);
assert.match(out, /asked with 2 buttons/);
assert.deepStrictEqual(session.clarify.options, ['PDF', 'DOCX']);
ok('a question with options is recorded on the session and the model is told to stop and wait');

const kb = cl.clarifyKeyboard(session.clarify);
assert.strictEqual(kb.inline_keyboard.length, 2);
assert.strictEqual(kb.inline_keyboard[0][0].text, 'PDF');
assert.strictEqual(kb.inline_keyboard[1][0].callback_data, 'cl:1');
ok('the options become one tappable row each');

assert.strictEqual(cl.clarifyAnswer(session.clarify, 'cl:1'), 'DOCX');
assert.strictEqual(cl.clarifyAnswer(session.clarify, 'cl:9'), null);
assert.strictEqual(cl.clarifyAnswer(session.clarify, 'menu'), null);
ok('a tap maps back to the option text, and anything else maps to nothing');

const taken = cl.takeClarify(session);
assert.ok(taken);
assert.strictEqual(session.clarify, undefined, 'the question is taken once');
assert.strictEqual(cl.takeClarify(session), null);
ok('the question is taken exactly once, so it is never asked twice');

assert.match(cl.clarifyTool({}, {}), /question is required/);
assert.match(cl.clarifyTool({ question: 'x', options: Array.from({ length: 9 }, (_, i) => 'o' + i) }, {}), /at most 8 options/);
assert.match(cl.clarifyTool({ question: 'x', options: ['a'.repeat(81)] }, {}), /under 80 characters/);
out = cl.clarifyTool({ question: 'Kya karna hai?', options: 'PDF | DOCX' }, {});
assert.match(out, /asked with 2 buttons/, 'a pipe-separated string is accepted as options');
assert.strictEqual(cl.clarifyKeyboard({ question: 'q', options: [] }), null);
ok('an empty question, too many options and an over-long option are refused; a free-text question has no buttons');

// ---- manage_catalog ----
out = cat.catalogTool({}, { stats: () => ({ nvidia: { model: 'nemotron-x', ok: 4, fail: 1, cooldown_s: 0 } }) });
assert.match(out, /- nvidia \(aka nim, nemotron\): chat_completions, tools\+vision, key yes, model nemotron-x, ok 4\/fail 1/);
assert.match(out, /- groq: chat_completions, tools, key yes/);
ok('the catalog lists each provider with its wire, capabilities, key and health');

out = cat.catalogTool({ action: 'models', provider: 'groq' }, { stats: () => ({}) });
assert.match(out, /groq: current model not resolved yet/);
assert.match(out, /fallback models: openai\/gpt-oss-120b/);
assert.match(out, /tool calls: yes/);
ok('one provider shows its current model, its fallback list and what it can do');

assert.match(cat.catalogTool({ action: 'models' }, { stats: () => ({}) }), /- nvidia: /);
assert.match(cat.catalogTool({ action: 'models', provider: 'nope' }, { stats: () => ({}) }), /no provider named nope/);
assert.match(cat.catalogTool({ action: 'wires' }, {}), /chat_completions/);
assert.match(cat.catalogTool({ action: 'nonsense' }, {}), /unknown action "nonsense"/);
ok('models for all providers, an unknown provider, the wire list and an unknown action all answer sensibly');

// ---- both are live tools ----
const agent = await import('../agent.js');
const names = agent.TOOLS.map((t) => t.function.name);
for (const want of ['clarify', 'manage_catalog']) assert.ok(names.includes(want), 'missing ' + want);
console.log('  ok ' + ++n + ' - clarify and manage_catalog are registered (' + names.length + ' tools)');

// the chat renderer is the same one bot.js uses
assert.match(cl.takeClarify({ clarify: { question: 'q', options: ['a'] } }) ? 'yes' : 'no', /yes/);
console.log('\nclarify + catalog: ' + n + ' checks passed');
