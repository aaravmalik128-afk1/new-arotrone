// Pins the approval allowlist: an allowed command runs, a near miss still asks, and the never-allow
// blocks ask even when someone tries to allow them. Run: node test/allowlist.test.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'allow-'));
process.env.HUB_DATA = tmp;
const C = await import('../control.js');
let fail = 0;
const is = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want))); if (!ok) fail++; };

is('empty list', C.allowList().length, 0);
is('add exact', !!C.allowAdd('git push --dry-run').item, true);
is('allowed exact', C.isAllowed('git push --dry-run'), true);
is('trailing space still exact', C.isAllowed('  git push --dry-run  '), true);
is('near miss asks', C.isAllowed('git push --dry-run origin main'), false);
is('different command asks', C.isAllowed('git push'), false);
is('duplicate refused', C.allowAdd('git push --dry-run').error, 'already allowed');
is('never allow rm -rf /', C.allowAdd('rm -rf /').error.startsWith('this one is never allowed'), true);
is('never allow mkfs', C.allowAdd('mkfs.ext4 /dev/sda1').error.startsWith('this one is never allowed'), true);
is('never allow dd', C.allowAdd('dd if=/dev/zero of=/dev/sda').error.startsWith('this one is never allowed'), true);
is('never allow reboot', C.allowAdd('reboot').error.startsWith('this one is never allowed'), true);
// Even if one gets written straight into the store, isAllowed refuses it.
const f = path.join(tmp, 'control.json');
const d = JSON.parse(fs.readFileSync(f, 'utf8'));
d.allow.push({ id: 'dead', cmd: 'rm -rf /', at: new Date().toISOString() });
fs.writeFileSync(f, JSON.stringify(d));
is('hand-edited never-allow is still refused', C.isAllowed('rm -rf /'), false);
is('remove works', C.allowRemove(C.allowList()[0].id).removed, 1);
is('after remove it asks', C.isAllowed('git push --dry-run'), false);
console.log(fail ? 'FAILED ' + fail : 'all allowlist guards held');
process.exit(fail ? 1 : 0);
