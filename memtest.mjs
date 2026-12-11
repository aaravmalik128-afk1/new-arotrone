import fs from 'node:fs';
globalThis.__HUBPAT = fs.readFileSync('/home/sandbox/hub/keys/github','utf8').trim();
const { converse, sharedSession, flushMemory } = await import('/tmp/aihub/agent.js');
const phase = process.argv[2]; const s = sharedSession('/tmp/t/w5'); fs.mkdirSync('/tmp/t/w5',{recursive:true}); await s.ready;
const q = async (t) => { const r = await converse(s, t, {}); console.log(JSON.stringify({ q: t, tools: r.toolCalls, reply: r.reply.slice(0, 160) })); };
if (phase === '1') { await q('Mera favourite subject physics hai aur main SSC GD ki taiyari kar raha hu, mera chhota bhai Rohan hai'); await q('Hello bhai'); await flushMemory(s); console.log('facts', JSON.stringify(s.facts)); }
else { await q('Mera bhai ka naam kya tha aur main kis exam ki taiyari kar raha hu?'); await q('pichli baat me maine kya bola tha?'); }
process.exit(0);
