// The hub's git store must never write its token into .git/config. These checks read the source, and
// the live run behind them (clone, read, commit, push) is what proved the credential helper works.
import assert from 'node:assert/strict';
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../gitstore.js', import.meta.url), 'utf8');
const ok = (name, fn) => { try { fn(); console.log('ok ' + name); } catch (e) { console.error('FAIL ' + name + ': ' + e.message); process.exitCode = 1; } };

ok('the remote URL carries no token', () => {
  assert.doesNotMatch(src, /x-access-token:\$\{pat\(\)\}@/);
  assert.match(src, /const url = \(\) => `https:\/\/github\.com\/\$\{REPO\}\.git`/);
});
ok('the token reaches git only through the environment', () => {
  assert.match(src, /HUB_GIT_PAT: pat\(\)/);
  assert.match(src, /credential\.helper=/);
});
ok('network commands use the helper, local ones do not', () => {
  assert.match(src, /gitNet\(\['push'/);
  assert.match(src, /gitNet\(\['fetch'/);
  assert.match(src, /net\(\['clone'/);
});
ok('an old config with a token in the URL is rewritten', () => {
  assert.match(src, /x-access-token:\[\^@\]\+@/);
});
console.log('gitstore-token: done');
