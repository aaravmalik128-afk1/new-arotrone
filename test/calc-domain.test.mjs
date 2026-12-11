// calc: arithmetic, units and dates with no network and no eval. domain_check: registration data and
// live DNS, keyless. The network parts are stubbed here; the real-run proof is prove-calc-domain.mjs.
import { test } from 'node:test';
import assert from 'node:assert';
import { calc, arith, domainCheck, quickTool, TOOLS_QUICK } from '../quick.js';

test('arithmetic follows the usual precedence', () => {
  assert.equal(arith('2+3*4'), 14);
  assert.equal(arith('(2+3)*4'), 20);
  assert.equal(arith('2^10'), 1024);
  assert.equal(arith('-5+2'), -3);
  assert.equal(arith('10%4'), 2);
  assert.equal(arith('sqrt(144)+round(2.6)'), 15);
  assert.equal(arith('max(3,9,4)'), 9);
  assert.equal(arith('1,200*2'), 2400, 'thousands separators are fine');
});

test('bad arithmetic is refused, never evaluated', () => {
  assert.throws(() => arith(''), /nothing to calculate/);
  assert.throws(() => arith('2+'), /expected a number/);
  assert.throws(() => arith('1/0'), /division by zero/);
  assert.throws(() => arith('(1+2'), /missing \)/);
  assert.throws(() => arith('process.exit(1)'), /only numbers/);
  assert.throws(() => arith('alert(1)'), /only numbers/);
});

test('units convert within a kind and refuse across kinds', () => {
  assert.equal(calc({ value: 75, from: 'kg', to: 'lb' }), '75 kg = 165.346697 lb');
  assert.equal(calc({ value: 100, from: 'sqft', to: 'sqm' }), '100 sqft = 9.290304 sqm');
  assert.equal(calc({ value: 5, from: 'km', to: 'm' }), '5 km = 5000 m');
  assert.match(calc({ value: 5, from: 'kg', to: 'km' }), /mass unit and "km" is a length unit/);
  assert.match(calc({ value: 5, from: 'kg', to: 'furlong' }), /do not know the unit "furlong"/);
});

test('temperature goes between c, f and k by name or letter', () => {
  assert.equal(calc({ value: 37, from: 'c', to: 'f' }), '37 C = 98.6 F');
  assert.equal(calc({ value: 100, from: 'celsius', to: 'fahrenheit' }), '100 C = 212 F');
  assert.equal(calc({ value: 0, from: 'k', to: 'c' }), '0 K = -273.15 C');
  assert.match(calc({ value: 20, from: 'c', to: 'kg' }), /temperature converts only between/);
});

test('dates: the gap between two days, and adding days', () => {
  const gap = calc({ date_from: '2026-12-10', date_to: '2027-01-15' });
  assert.match(gap, /^36 day\(s\) from 2026-12-10 to 2027-01-15/);
  assert.match(gap, /5 week\(s\) and 1 day\(s\)/);
  const added = calc({ date_from: '2026-12-10', add_days: 30 });
  assert.match(added, /= 2027-01-09/);
  const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(Date.UTC(2027, 0, 9)).getUTCDay()];
  assert.match(added, new RegExp(weekday), 'the weekday matches the real calendar');
  assert.match(calc({ date_from: '2026-02-30', date_to: '2026-03-01' }), /not a real date/);
});

test('an expression, a conversion and a date are all reachable from one tool', () => {
  assert.equal(calc({ expression: '(1200*1.18)+50' }), '(1200*1.18)+50 = 1466');
  assert.match(calc({}), /give an expression, a value with from\/to units, or two dates/);
});

// ---- domain_check with the network stubbed ----
const stub = (rdap, dns = {}) => {
  globalThis.fetch = async (url) => {
    const u = String(url);
    const body = u.includes('rdap.org/domain/') ? rdap : (dns[new URL(u).searchParams.get('type')] || { Status: 3 });
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  };
};

test('domain_check reads registration data and DNS', async () => {
  stub({
    ldhName: 'example-shop.test',
    events: [{ eventAction: 'registration', eventDate: '2026-11-01T00:00:00Z' }, { eventAction: 'expiration', eventDate: '2027-11-01T00:00:00Z' }],
    entities: [{ roles: ['registrar'], vcardArray: ['vcard', [['fn', {}, 'text', 'Example Registrar']]] }],
    nameservers: [{ ldhName: 'NS1.EXAMPLE.TEST' }],
    status: ['client transfer prohibited'],
  }, { A: { Answer: [{ data: '203.0.113.10' }] }, MX: { Answer: [{ data: '10 mail.example-shop.test.' }] } });
  const out = await domainCheck({ domain: 'https://www.Example-Shop.test/cart' });
  assert.match(out, /domain: example-shop\.test/, 'the url is reduced to its domain');
  assert.match(out, /registered: 2026-11-01/);
  assert.match(out, /WARNING: this domain is less than 90 days old/);
  assert.match(out, /registrar: Example Registrar/);
  assert.match(out, /nameservers: ns1\.example\.test/);
  assert.match(out, /address: 203\.0\.113\.10/);
  assert.match(out, /mail: 10 mail\.example-shop\.test\./);
  assert.match(out, /RDAP, keyless/);
  assert.match(out, /DNS-over-HTTPS, keyless/);
});

test('an old domain gets no warning, and a domain with no RDAP says so', async () => {
  stub({ events: [{ eventAction: 'registration', eventDate: '2007-10-09T00:00:00Z' }] }, { A: { Answer: [{ data: '1.2.3.4' }] } });
  const old = await domainCheck({ domain: 'github.com' });
  assert.match(old, /days old/);
  assert.ok(!/WARNING/.test(old), 'no young-domain warning for a 2007 domain');
  stub({}, {});
  const none = await domainCheck({ domain: 'nodata.test' });
  assert.match(none, /registration data: not published|RDAP lookup failed/);
  assert.match(none, /no A record, so the domain does not point anywhere/);
});

test('something that is not a domain is refused', async () => {
  assert.match(await domainCheck({ domain: 'not a domain' }), /does not look like a domain name/);
  assert.match(await domainCheck({}), /does not look like a domain name/);
});

test('both tools are in the surface and reachable by name', async () => {
  const names = TOOLS_QUICK.map((t) => t.function.name);
  for (const n of ['calc', 'domain_check']) assert.ok(names.includes(n), n);
  assert.equal(await quickTool('calc', { expression: '3*3' }), '3*3 = 9');
  const dict = TOOLS_QUICK.find((t) => t.function.name === 'dictionary').function.description;
  assert.match(dict, /Wiktionary/, 'the dictionary description names the source it really uses');
});
