// Pins the page-title check: a title the tool really returned is not flagged, and a title that no tool
// returned still is. Run: node test/pageclaims.test.mjs
import { notePageFacts, checkPageClaims, clearFacts } from '../verify.js';
let fail = 0;
const is = (n, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); console.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : ' got=' + JSON.stringify(got))); if (!ok) fail++; };

clearFacts('t1');
notePageFacts('t1', 'read_page', 'status 200\nurl https://books.toscrape.com/x\ntitle A Light in the Attic | Books to Scrape - Sandbox\ndesc');
is('read_page shape: real title is not flagged', checkPageClaims('Product ka title "A Light in the Attic" hai aur price £51.77', 't1'), []);
is('read_page shape: invented title is flagged', checkPageClaims('Product ka title "The Hobbit" hai', 't1').length, 1);

clearFacts('t2');
notePageFacts('t2', 'browser_read', '[page] url=https://example.com/a title=Example Domain hash=abc123 len=99');
is('[page] shape: real title is not flagged', checkPageClaims('page title "Example Domain"', 't2'), []);
is('[page] shape: invented title is flagged', checkPageClaims('page title "Something Else Entirely"', 't2').length, 1);

clearFacts('t4');
notePageFacts('t4', 'browse_look', 'look https://books.toscrape.com/x\nstatus 200 | 823ms | final https://books.toscrape.com/x\ntitle A Light in the Attic | Books to Scrape - Sandbox');
is('browse_look shape: real title is not flagged', checkPageClaims('Title "A Light in the Attic" hai aur price £51.77', 't4'), []);
is('browse_look shape: invented title is flagged', checkPageClaims('Title "The Hobbit" hai', 't4').length, 1);

clearFacts('t5');
notePageFacts('t5', 'run_shell', 'some output\ntitle Not A Page\nhttps://example.com');
is('non-fetch output never becomes a page', checkPageClaims('page title "Not A Page"', 't5').length, 1);

clearFacts('t3');
is('no page at all still flags', checkPageClaims('page title "Anything Here"', 't3').length, 1);
console.log(fail ? 'FAILED ' + fail : 'all page-claim guards held');
process.exit(fail ? 1 : 0);
