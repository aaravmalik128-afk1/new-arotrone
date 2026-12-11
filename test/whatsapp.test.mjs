// WhatsApp sending: the checks that run before any browser work, so a wrong number or an empty message
// never opens a chat at all. The send itself needs a logged-in WhatsApp Web session.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { whatsappSend, onlyDigits } from '../whatsapp.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-data-'));
process.env.HUB_DATA = tmp;
process.env.HUB_WORK = tmp;
process.env.HUB_PW = path.join(tmp, 'pw');

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);

assert.equal(onlyDigits('+91 90000 00001'), '919000000001');
assert.equal(onlyDigits('(91) 893-6959'), '918936959');
ok('a number is reduced to digits with the country code kept');

assert.match(await whatsappSend('t', { to: '123', text: 'hi' }), /country code, digits only/);
assert.match(await whatsappSend('t', { to: '', text: 'hi' }), /country code/);
ok('a number that is too short is refused before a chat opens');

assert.match(await whatsappSend('t', { to: '919000000001', text: '   ' }), /message text is empty/);
assert.match(await whatsappSend('t', { to: '919000000001', text: 'x'.repeat(4001) }), /longer than WhatsApp takes/);
ok('an empty message and an oversized one are refused before a chat opens');

console.log('whatsapp: ' + n + ' checks passed');
