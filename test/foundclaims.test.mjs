// A reply may not present something as found outside unless a tool in the same turn produced it.
// The real failure: a turn printed a fake tool-call block, then "arxiv se 2 papers mil gaye" with two
// invented titles. This covers the general shape - link, paper id, price, result count, quoted title,
// written-out date - and proves a real run keeps its real answer.
import assert from 'node:assert';
import { stripActionClaims, stripFakeToolCalls, noteAction, clearActions } from '../verify.js';

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok', pass, m); };
const run = (text, key) => stripActionClaims(text, key);

const noTools = 'k:found1'; clearActions(noTools);
const fake = stripFakeToolCalls('theek hai\n<tool_call>\n<tool name="arxiv">{"query":"rag"}</tool_call>\narxiv se 2 papers mil gaye.');
ok(fake.had === true && !/tool_call/.test(fake.text), 'the fake tool-call block is removed from the reply');
const stripped = run(fake.text, noTools);
ok(!/arxiv se 2 papers mil gaye/i.test(stripped), 'the "X se Y mila" claim is gone: ' + JSON.stringify(stripped).slice(0, 90));
ok(/koi link, paper, price ya number maine khud nahi dekha/.test(stripped), 'and it says plainly that nothing was looked at');

const cases = {
  link: 'Yeh dekho https://example.com/paper/123 par hai.',
  price: 'Uska price ₹2,499 hai.',
  count: 'Mujhe 7 results mile is search me.',
  arxivid: 'Paper arXiv:2612.15364 padha ja sakta hai.',
  quoted: 'Uska title "Retrieval Augmented Generation for Knowledge Intensive Tasks" hai.',
  date: 'Wo 9 December 2026 ko publish hua.',
};
for (const [name, line] of Object.entries(cases)) {
  const k = 'k:' + name; clearActions(k);
  const out = run(line, k);
  ok(/maine khud nahi dekha/.test(out) && !out.includes(line), 'stripped a ' + name + ' claim with no tool behind it');
}

const withTool = 'k:found2'; clearActions(withTool);
noteAction(withTool, 'arxiv', '1. Some real paper\n   2026-12-09\n   https://arxiv.org/abs/2612.15364');
const kept = run('arxiv se 2 papers mil gaye: arXiv:2612.15364 aur ek aur.', withTool);
ok(/arxiv se 2 papers mil gaye/.test(kept) && !/maine khud nahi dekha/.test(kept), 'a real arXiv run keeps its own claim and its id');

const plain = 'k:found3'; clearActions(plain);
const t = 'Theek hai, main ye kaam shuru karta hoon. Do minute lagenge.';
ok(run(t, plain) === t, 'an ordinary reply is not touched');
console.log('foundclaims:', pass, 'checks passed');
