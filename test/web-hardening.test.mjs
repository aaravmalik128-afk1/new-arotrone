// The web surface: the shell route is off unless the owner turns it on, a token in the URL is only a
// login exchange (never an API credential), and the cookie it sets is short-lived.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../web.js', import.meta.url), 'utf8');
const ok = (name, fn) => { try { fn(); console.log('ok ' + name); } catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

ok('the shell route refuses unless HUB_EXEC_ON=1', () => {
  assert.match(src, /HUB_EXEC_ON/, 'exec route must check HUB_EXEC_ON');
  assert.match(src, /exec is off: set HUB_EXEC_ON=1/, 'exec route must say it is off');
});
ok('a ?k= token is only accepted off the API paths', () => {
  const i = src.indexOf("u.searchParams.get('k')");
  assert.ok(i > 0, 'the ?k= exchange still exists');
  const line = src.slice(Math.max(0, i - 400), i + 80);
  assert.match(line, /!u\.pathname\.startsWith\('\/api\/'\)/, 'API paths must not accept ?k=');
});
ok('the login cookie lifetime comes from HUB_SESSION_TTL with a short default', () => {
  assert.match(src, /HUB_SESSION_TTL \|\| 43200/, 'default session length should be 12 hours');
  assert.match(src, /Max-Age=\$\{ttl\}/, 'the cookie should use the computed ttl');
  assert.doesNotMatch(src, /Max-Age=31536000/, 'no hardcoded year-long cookie');
});
ok('the listener binds loopback by default', () => {
  assert.match(src, /HUB_HTTP_HOST \|\| '127\.0\.0\.1'/, 'listen host must default to loopback');
  assert.doesNotMatch(src, /listen\(PORT, '0\.0\.0\.0'/, 'no hardcoded 0.0.0.0 bind');
});
ok('an Authorization bearer is accepted for API calls', () => {
  assert.match(src, /authorization \|\| ''\)\.replace\(\/\^Bearer/, 'bearer auth must be read');
});
console.log('web-hardening: done');
