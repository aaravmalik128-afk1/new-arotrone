// Pins the profile helpers: the tool is in the registry, it is always visible (a tool the owner is told
// to use by name must not be hidden behind tool_search), and the three actions are the ones built.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.HUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'prof-'));
let fail = 0;
const is = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : ' got=' + JSON.stringify(got))); if (!ok) fail++; };
const B = await import('../browser.js');
const D = await import('../deferral.js');
const t = B.BROWSER_TOOLS.find((x) => x.function.name === 'browser_profile');
is('browser_profile is in the tool registry', !!t, true);
is('it documents all three actions', /list/.test(t.function.description) && /export/.test(t.function.description) && /close/.test(t.function.description), true);
is('it is always visible', D.CORE.has('browser_profile'), true);
is('profileList works with nothing open', B.profileList(), []);
is('export with no session says so', (await B.profileExport('nope')).error, 'no open browser session for "nope"');
is('close with no session is honest', (await B.profileClose('nope')).closed, false);
console.log(fail ? 'FAILED ' + fail : 'browser profile guards held');
process.exit(fail ? 1 : 0);
