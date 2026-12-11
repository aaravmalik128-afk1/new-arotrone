// A tool the model cannot see is a missing tool. These are the exact sentences that failed on the hub:
// "hub_dump tool chalao" answered "no such tool", and an arXiv request never reached the arxiv tool.
import assert from 'node:assert';
import { unlockForText, activeTools, CORE } from '../deferral.js';

const all = ['hub_dump', 'hub_logs', 'hub_backup', 'mcp_call', 'mcp_list', 'arxiv', 'geocode', 'route', 'worktree_list', 'sherlock']
  .map((n) => ({ type: 'function', function: { name: n, description: n + ' tool' } }));

let pass = 0;
const ok = (c, m) => { assert.ok(c, m); pass++; console.log('  ok', pass, m); };
const visible = (sess) => activeTools(all, sess).map((t) => t.function.name);

const s1 = {};
ok(!visible(s1).includes('hub_dump'), 'before the turn, hub_dump is not in the visible list');
const picked = unlockForText(s1, 'hub_dump tool chalao aur uska poora output dikhao', all);
ok(picked.includes('hub_dump'), 'the exact name in the sentence unlocks it: ' + picked.join(','));
ok(visible(s1).includes('hub_dump'), 'and it is in the visible list for this same turn');

const s2 = {};
ok(unlockForText(s2, 'hub dump dikhao', all).includes('hub_dump'), 'the spaced form "hub dump" unlocks it');
const s3 = {};
ok(unlockForText(s3, 'arxiv par graph neural networks ke 2 papers dhoondo', all).includes('arxiv'), 'naming arxiv unlocks the arxiv tool');
const s4 = {};
const p4 = unlockForText(s4, 'mcp_list chalao phir mcp_call se echo tool chalao', all);
ok(p4.includes('mcp_list') && p4.includes('mcp_call'), 'two names in one sentence unlock both: ' + p4.join(','));
const s5 = {};
ok(unlockForText(s5, 'kal ka mausam kaisa hai', all).length === 0, 'an unrelated sentence unlocks nothing');
const s6 = {};
unlockForText(s6, 'hub_dump hub_logs hub_backup mcp_call mcp_list arxiv geocode route worktree_list sherlock', all);
ok((s6.toolsUnlocked || new Set()).size <= 4, 'never more than 4 unlocks in one turn: ' + (s6.toolsUnlocked || new Set()).size);
ok([...CORE].includes('web_search'), 'the core set is untouched');
console.log('toolunlock:', pass, 'checks passed');
