// Pins the context engine: the skill a turn is about is described in full, the others are still named,
// and nothing ever disappears from the library. Run: node test/context.test.mjs
import { render, pick, scoreSkill, tokens } from '../context.js';
import { SKILLS } from '../tools4.js';
let fail = 0;
const is = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : ' got=' + JSON.stringify(got) + ' want=' + JSON.stringify(want))); if (!ok) fail++; };

is('stopwords gone', tokens('make a video of the thing'), ['video', 'thing']);
is('name hit beats desc hit', scoreSkill('video clip work', 'video', 'nothing here') > scoreSkill('video clip work', 'other', 'nothing here'), true);
is('video turn picks shorts first', render('make a short video from this long clip with captions', SKILLS).picked[0], 'shorts');
is('humanize turn picks humanizer first', render('rewrite this so it sounds human', SKILLS).picked[0], 'humanizer');
is('3d turn picks threejs first', render('build a three.js animated scene for the site', SKILLS).picked[0], 'threejs');
const r = render('kya haal hai', SKILLS);
is('a turn matching nothing still gets skills', r.picked.length >= 3, true);
is('every skill stays named somewhere', r.total, Object.keys(SKILLS).length);
is('picked are described, the rest are named only', /also available, name only/.test(r.text), true);
is('a picked skill is not also in the rest list', r.picked.every((n) => !new RegExp('also available.*\\b' + n + '\\b').test(r.text)), true);
console.log(fail ? 'FAILED ' + fail : 'all context-engine guards held');
process.exit(fail ? 1 : 0);
