// weather, currency, pincode, wiki: four keyless answer tools, tested with a stubbed source.
import assert from 'node:assert/strict';
import { weather, currency, pincode, wiki, ifsc, dictionary, news, quickTool, QUICKNAMES } from '../quick.js';
let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };

const withFetch = async (fn, impl) => {
  const real = globalThis.fetch;
  globalThis.fetch = impl;
  try { return await fn(); } finally { globalThis.fetch = real; }
};
const json = (body, status = 200) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

// weather
const w = await withFetch(() => weather({ place: 'Meerut' }), async (u) => {
  if (String(u).includes('geocoding')) return (json({ results: [{ name: 'Meerut', admin1: 'Uttar Pradesh', country: 'India', latitude: 28.98, longitude: 77.7 }] }))();
  return (json({ current: { temperature_2m: 21.4, apparent_temperature: 20.1, relative_humidity_2m: 55, weather_code: 3, wind_speed_10m: 8.2 }, daily: { temperature_2m_max: [27.2, 26.8], temperature_2m_min: [12.6, 12.1], precipitation_probability_max: [5, 10], weather_code: [3, 1] } }))();
});
assert.match(w, /Meerut, Uttar Pradesh, India/); assert.match(w, /21\.4°C/); assert.match(w, /tomorrow/); assert.match(w, /open-meteo/); ok('weather answers with place, now, today and tomorrow');

const wNoPlace = await weather({});
assert.match(wNoPlace, /^error: which place/); ok('weather asks for a place instead of guessing');

const wMiss = await withFetch(() => weather({ place: 'zzzz' }), json({ results: [] }));
assert.match(wMiss, /^error: could not find a place/); ok('an unknown place is named');

// currency
const c = await withFetch(() => currency({ amount: 100, from: 'usd', to: 'inr' }), json({ amount: 1, base: 'USD', date: '2026-12-10', rates: { INR: 88.42 } }));
assert.match(c, /100 USD = 8842 INR/); assert.match(c, /frankfurter/); ok('currency converts and names the rate and date');

const cSame = await currency({ amount: 5, from: 'INR', to: 'INR' });
assert.match(cSame, /same currency/); ok('same currency needs no call');

const cNo = await withFetch(() => currency({ from: 'USD', to: 'XYZ' }), json({ rates: {} }));
assert.match(cNo, /^error: no rate for USD to XYZ/); ok('an unsupported pair is named, not faked');

// pincode
const p = await withFetch(() => pincode({ pin: '250001' }), json([{ Status: 'Success', PostOffice: [{ Name: 'Meerut Cantt', District: 'Meerut', State: 'Uttar Pradesh', Country: 'India' }, { Name: 'Meerut City' }] }]));
assert.match(p, /Meerut Cantt, Meerut, Uttar Pradesh/); assert.match(p, /1 more post offices/); ok('pincode answers with area, district and state');

const pBad = await pincode({ pin: '123' });
assert.match(pBad, /^error: an Indian PIN code is 6 digits/); ok('a short PIN is refused by name');

// wiki
const k = await withFetch(() => wiki({ query: 'Meerut' }), async (u) => {
  if (String(u).includes('list=search')) return (json({ query: { search: [{ title: 'Meerut' }] } }))();
  return (json({ extract: 'Meerut is a city in Uttar Pradesh, India.', content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Meerut' } } }))();
});
assert.match(k, /^Meerut\nMeerut is a city/); assert.match(k, /https:\/\/en\.wikipedia\.org\/wiki\/Meerut/); ok('wiki answers with the summary and the link');

const kMiss = await withFetch(() => wiki({ query: 'qzxqzx' }), json({ query: { search: [] } }));
assert.match(kMiss, /^error: nothing on Wikipedia for/); ok('nothing found is said, not invented');


// ifsc, dictionary, news
const i1 = await withFetch(() => ifsc({ code: 'sbin0001234' }), json({ BANK: 'State Bank of India', BRANCH: 'HAJIGANJ', CITY: 'PATNA', STATE: 'BIHAR', MICR: '800002019' }));
assert.match(i1, /^SBIN0001234: State Bank of India, HAJIGANJ branch, PATNA, BIHAR/); assert.match(i1, /MICR 800002019/); ok('ifsc answers with bank, branch and MICR');
assert.match(await ifsc({ code: 'abc' }), /^error: an IFSC code is 11 characters/); ok('a short IFSC is refused by name');

const d1 = await withFetch(() => dictionary({ word: 'serendipity' }), json({ en: [{ partOfSpeech: 'Noun', definitions: [{ definition: 'A fortunate <i>accident</i>.' }] }] }));
assert.match(d1, /- \(Noun\) A fortunate accident\./); ok('dictionary strips the markup and keeps the meaning');
assert.match(await withFetch(() => dictionary({ word: 'zzzz' }), json({})), /^error: no entry for/); ok('a word with no entry is named');

const n1 = await withFetch(() => news({ query: 'Meerut', count: 2 }), async () => ({ ok: true, status: 200, text: async () => '<rss><channel><item><title>Big &amp; small news</title><source>The Wire</source><pubDate>Thu, 10 Dec 2026</pubDate></item></channel></rss>' }));
assert.match(n1, /- Big & small news \[The Wire\]/); ok('news strips the feed markup and keeps the source name');
assert.match(await withFetch(() => news({ query: 'x' }), async () => ({ ok: true, status: 200, text: async () => '<rss></rss>' })), /^error: the news feed returned no headlines/); ok('an empty feed is said, not faked');

// the dispatcher and the tool list
assert.ok(['weather','currency','pincode','wiki','ifsc','dictionary','news'].every((x) => QUICKNAMES.has(x))); ok('all seven are registered tools');
const err = await withFetch(() => quickTool('weather', { place: 'Meerut' }), async () => { throw new Error('source answered 500'); });
assert.match(err, /^error: source answered 500/); ok('a broken source comes back as an error, not a blank answer');

console.log('\nquick: ' + n + ' checks passed');
