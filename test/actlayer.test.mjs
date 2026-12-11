// observe -> act -> extract: the matching is pure and tested without a browser; the tool wrappers are
// tested against a fake page so the refusals (nothing matches, two things tie, no text given) are real.
import { test } from 'node:test';
import assert from 'node:assert';
import { scoreMatch, bestMatch, describeObserve, observePage, actOnPage, normalizeSchema, extractFromPage, TOOLS_ACT, ACTNAMES } from '../actlayer.js';

const ITEMS = [
  { role: 'field', tag: 'input', name: 'Email', type: 'email', selector: '#email' },
  { role: 'field', tag: 'input', name: 'Password', type: 'password', selector: '#pass' },
  { role: 'button', tag: 'button', name: 'Sign in', selector: 'button.primary' },
  { role: 'link', tag: 'a', name: 'Forgot password?', selector: 'a.help' },
  { role: 'button', tag: 'button', name: 'Cancel', selector: 'button.ghost' },
];
const fakePage = (items = ITEMS) => ({ evaluate: async () => items });

test('a described action picks the element it means', () => {
  assert.equal(bestMatch('click Sign in', ITEMS).match.name, 'Sign in');
  assert.equal(bestMatch('type into Email', ITEMS).match.name, 'Email');
  assert.equal(bestMatch('click Forgot password', ITEMS).match.name, 'Forgot password?');
  assert.equal(bestMatch('press Cancel', ITEMS).match.name, 'Cancel');
});

test('a typing action does not pick a button, and a click does not pick a field', () => {
  assert.notEqual(bestMatch('type the password', ITEMS).match.role, 'button');
  assert.equal(bestMatch('click Email', ITEMS).match.role, 'field', 'with no other signal the word itself wins');
  assert.ok(scoreMatch('type into Password', ITEMS[1]) > scoreMatch('type into Password', ITEMS[2]));
});

test('nothing matching is a refusal, not a guess', () => {
  const r = bestMatch('click Delete account', ITEMS);
  assert.equal(r.match, null);
  assert.match(r.reason, /nothing on this page matches "click Delete account"/);
});

test('two equal candidates are refused and both are named', () => {
  const twin = [
    { role: 'button', tag: 'button', name: 'Continue', selector: '#a' },
    { role: 'button', tag: 'button', name: 'Continue', selector: '#b' },
  ];
  const r = bestMatch('click Continue', twin);
  assert.equal(r.match, null);
  assert.match(r.reason, /more than one thing/);
});

test('an exact name beats a partial one', () => {
  const c = [{ role: 'button', tag: 'button', name: 'Sign', selector: '#x' }, { role: 'button', tag: 'button', name: 'Sign in', selector: '#y' }];
  assert.equal(bestMatch('Sign in', c).match.name, 'Sign in');
});

test('observe groups what the page offers and describes it', () => {
  return observePage(fakePage()).then((o) => {
    assert.equal(o.count, 5);
    assert.equal(o.groups.field.length, 2);
    assert.equal(o.groups.button.length, 2);
    const text = describeObserve(o);
    assert.match(text, /this page offers 5 thing\(s\) to do/);
    assert.match(text, /fields \(2\):/);
    assert.match(text, /Sign in \[\]  \(button\.primary\)|Sign in.*button\.primary/);
  });
});

test('an empty page says so instead of pretending', async () => {
  const o = await observePage(fakePage([]));
  assert.equal(o.count, 0);
  assert.match(describeObserve(o), /nothing on this page can be acted on/);
});

test('no page open is a named refusal', async () => {
  assert.match(describeObserve(await observePage(null)), /error: no page is open/);
  assert.match(await actOnPage(null, 'click Sign in'), /error: no page is open/);
});

test('act clicks through the browser callback and reports what it clicked', async () => {
  const seen = [];
  const out = await actOnPage(fakePage(), 'click Sign in', { click: async (sel) => { seen.push(sel); return 'ok'; } });
  assert.deepEqual(seen, ['button.primary']);
  assert.match(out, /clicked Sign in \(button\.primary\)/);
});

test('act types through the callback, and refuses a type with no text', async () => {
  const seen = [];
  const out = await actOnPage(fakePage(), 'type into Email', { text: 'a@b.co', type: async (sel, t) => { seen.push(sel + '=' + t); return 'ok'; } });
  assert.deepEqual(seen, ['#email=a@b.co']);
  assert.match(out, /typed "a@b.co" into Email/);
  assert.match(await actOnPage(fakePage(), 'type into Email', { type: async () => 'x' }), /you asked to type but gave no text/);
});

test('the schema is checked before the page is touched', () => {
  assert.deepEqual(normalizeSchema({ title: 'h1' }), { title: { selector: 'h1', attr: 'text', all: false } });
  assert.deepEqual(normalizeSchema({ links: { selector: 'a', attr: 'href', all: true } }), { links: { selector: 'a', attr: 'href', all: true } });
  assert.throws(() => normalizeSchema({}), /schema is empty/);
  assert.throws(() => normalizeSchema({ a: { attr: 'href' } }), /needs a selector/);
});

test('extract returns the data and names what it could not find', async () => {
  const page = { evaluate: async () => ({ title: 'Example Domain', links: [] }) };
  const r = await extractFromPage(page, { title: 'h1', links: { selector: 'a', all: true } });
  assert.equal(r.data.title, 'Example Domain');
  assert.deepEqual(r.missing, ['links']);
  const bad = await extractFromPage(page, {});
  assert.match(bad.error, /schema is empty/);
});

test('the three tools are in the tool surface', () => {
  const names = TOOLS_ACT.map((t) => t.function.name);
  assert.deepEqual(names, ['page_observe', 'page_act', 'page_extract']);
  for (const n of names) assert.ok(ACTNAMES.has(n));
  const act = TOOLS_ACT.find((t) => t.function.name === 'page_act').function;
  assert.deepEqual(act.parameters.required, ['description']);
  assert.match(act.description, /ek hi cheez|Ek hi cheez/);
});
