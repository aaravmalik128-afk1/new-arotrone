// Boot guard: the module graph loads and a session can be built. This exists because a template change
// shipped a `TURN_TEXT is not defined` at boot and took the hub down - a one-second import would have
// caught it. Run: node test/boot.test.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'boot-'));
process.env.HUB_DATA = tmp;
let fail = 0;
const is = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : ' got=' + JSON.stringify(got))); if (!ok) fail++; };
const A = await import('../agent.js');
is('agent.js imports', typeof A.newSession, 'function');
const s = A.newSession('/tmp', 'admin');
is('a session has a system prompt', s.messages[0].content.length > 1000, true);
is('the skill block is in it', /SKILL LIBRARY/.test(s.messages[0].content), true);
is('the context engine picked skills', /also available, name only/.test(s.messages[0].content), true);
is('no boot-time reference error', true, true);
console.log(fail ? 'FAILED ' + fail : 'boot guards held');
process.exit(fail ? 1 : 0);
