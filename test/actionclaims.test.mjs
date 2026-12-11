// Action claims: a reply can only state a send, a file, a schedule or a job that this run recorded.
import assert from 'node:assert/strict';
import { noteAction, stripActionClaims, clearActions, actionFacts } from '../verify.js';
process.env.HUB_DATA = process.env.HUB_DATA || '/tmp/hdactionclaims';
const { finalizeReply } = await import('../agent.js');
let n = 0; const ok = (m) => { n++; console.log('  ok ' + n + ' ' + m); };

clearActions('k:a');
const stripped = stripActionClaims('Mail bhej diya sirf tumhe. Baaki kaam kal.', 'k:a');
ok(!/bhej diya/.test(stripped), 'an unrecorded send claim is dropped');
ok(/koi message nahi bheja/.test(stripped), 'the honest line replaces it');
ok(/Baaki kaam kal/.test(stripped), 'the rest of the reply survives');

noteAction('k:b', 'send_message', 'sent (id: 7712)');
const kept = stripActionClaims('Mail bhej diya sirf tumhe.', 'k:b');
ok(/bhej diya/.test(kept) && !/nahi bheja/.test(kept), 'a recorded send claim survives');
ok(actionFacts('k:b').send === 1, 'the ledger counts the send');

noteAction('k:c', 'send_message', 'error: no channel');
ok(/nahi bheja/.test(stripActionClaims('Mail bhej diya.', 'k:c')), 'a failed send is not evidence');

clearActions('k:d');
ok(/koi file nahi likhi/.test(stripActionClaims('File likh diya /tmp/x.txt me.', 'k:d')), 'an unrecorded file claim is dropped');
noteAction('k:e', 'write_file', 'wrote 12 bytes to /tmp/x.txt');
ok(/likh diya/.test(stripActionClaims('File likh diya /tmp/x.txt me.', 'k:e')), 'a recorded write survives');

clearActions('k:f');
ok(/koi schedule ya reminder nahi bana/.test(stripActionClaims('Reminder set kar diya 9 baje ka.', 'k:f')), 'an unrecorded reminder claim is dropped');
ok(/koi background job nahi chala/.test(stripActionClaims('Job start kar diya, background me chal raha hai.', 'k:f')), 'an unrecorded job claim is dropped');

clearActions('k:g');
const imperative = 'Tum ye message bhej do, phir batao.';
ok(stripActionClaims(imperative, 'k:g') === imperative, 'telling him to send something is not a claim');
// the quick lane, where the invented job ids and fake page results came from, goes through finalizeReply
clearActions('k:chat');
const quick = finalizeReply('File likh diya /tmp/proof.txt me. Baaki kaam kal.', null);
ok(!/likh diya/.test(quick) && /koi file nahi likhi/.test(quick), 'a tool-less reply cannot claim a file it never wrote');
noteAction('k:chat', 'write_file', 'wrote 12 bytes to /tmp/proof.txt');
const backed = finalizeReply('File likh diya /tmp/proof.txt me.', null);
ok(/likh diya/.test(backed) && !/nahi likhi/.test(backed), 'a reply backed by a real write keeps its sentence');
console.log('actionclaims: ' + n + ' checks passed');
