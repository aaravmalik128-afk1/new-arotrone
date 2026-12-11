// Office files and zips: built in plain Node, checked by reading them back.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'office-test-'));
process.env.HUB_DATA = path.join(tmp, 'data'); fs.mkdirSync(process.env.HUB_DATA, { recursive: true });
process.env.HUB_WORK = path.join(tmp, 'work'); fs.mkdirSync(process.env.HUB_WORK, { recursive: true });
const { zipCreate, zipRead, crc32, makeDocx, makeXlsx, zipFiles, makeOfficeFile } = await import('../officefiles.js');

let n = 0;
const ok = (m) => console.log('  ok ' + (++n) + ' - ' + m);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'office-root-'));

// 1. A zip round-trips, including a nested name and non-Latin text.
{
  const buf = zipCreate([
    { name: 'a.txt', data: 'hello' },
    { name: 'dir/b.txt', data: 'deep' },
    { name: 'hindi.txt', data: 'नमस्ते दुनिया' },
    { name: 'stored.bin', data: Buffer.from([0, 1, 2, 3]), store: true },
  ]);
  const back = zipRead(buf);
  assert.deepEqual(back.map((e) => e.name), ['a.txt', 'dir/b.txt', 'hindi.txt', 'stored.bin']);
  assert.equal(back[0].data.toString(), 'hello');
  assert.equal(back[2].data.toString(), 'नमस्ते दुनिया');
  assert.deepEqual([...back[3].data], [0, 1, 2, 3]);
  ok('a zip round-trips through its own writer and reader, with unicode names and stored entries');
}

// 2. A damaged archive is refused rather than half-read.
{
  const buf = zipCreate([{ name: 'a.txt', data: 'hello world' }]);
  assert.throws(() => zipRead(Buffer.from('not a zip at all')), /no end-of-central-directory/);
  const broken = Buffer.from(buf);
  broken[broken.length - 30] ^= 0xff; // flip a byte in the compressed body
  assert.throws(() => zipRead(broken), /damaged|checksum|wrong size|bad central|not a valid zip/);
  ok('a file that is not a zip, and one with a flipped byte, are both refused');
}

// 3. crc32 matches the known value for "123456789".
{
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  ok('crc32 matches the reference value for 123456789');
}

// 4. A docx has the parts Word needs, and its text is in the document.
{
  const buf = makeDocx([{ text: 'Report', style: 'title' }, { text: 'first point', bullet: true }, 'line one\nline two', '<not a tag> & "quotes"']);
  const parts = zipRead(buf).map((e) => e.name).sort();
  assert.deepEqual(parts, ['[Content_Types].xml', '_rels/.rels', 'word/_rels/document.xml.rels', 'word/document.xml', 'word/numbering.xml']);
  const doc = zipRead(buf).find((e) => e.name === 'word/document.xml').data.toString();
  assert.match(doc, /<w:pStyle w:val="Title"\/>/);
  assert.match(doc, /<w:numPr>/);
  assert.match(doc, /<w:br\/>/);
  assert.match(doc, /&lt;not a tag&gt; &amp; &quot;quotes&quot;/);
  ok('a docx carries the five parts Word needs, keeps the line break, and escapes the text');
}

// 5. A control character cannot get into the XML and break the file.
{
  const buf = makeDocx(['ok\u0007bad']);
  const doc = zipRead(buf).find((e) => e.name === 'word/document.xml').data.toString();
  assert.ok(!/[\u0000-\u0008]/.test(doc));
  assert.match(doc, /okbad/);
  ok('a control character is stripped instead of making the file unreadable');
}

// 6. An xlsx keeps numbers as numbers, and refuses a sheet name Excel would reject.
{
  const buf = makeXlsx({ sheets: [{ name: 'a/b:c*', rows: [['name', 'score'], ['Aarav', 42.5], [true, null]] }] });
  const wb = zipRead(buf).find((e) => e.name === 'xl/workbook.xml').data.toString();
  assert.match(wb, /name="a-b-c-"/);
  const sheet = zipRead(buf).find((e) => e.name === 'xl/worksheets/sheet1.xml').data.toString();
  assert.match(sheet, /<c r="B2"><v>42.5<\/v><\/c>/);
  assert.match(sheet, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">Aarav<\/t><\/is><\/c>/);
  assert.match(sheet, /t="b"><v>1<\/v>/);
  ok('an xlsx keeps a float and a boolean typed, and a sheet name is made legal');
}

// 7. The tools work through the work dir and stay inside it.
{
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello');
  fs.mkdirSync(path.join(root, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(root, 'sub', 'b.txt'), 'deep');
  assert.match(zipFiles(root, { action: 'create', path: 'out.zip', files: ['a.txt'], folders: ['sub'], text: 'note', name: 'n.txt' }), /wrote out\.zip \(3 entries/);
  assert.match(zipFiles(root, { action: 'list', path: 'out.zip' }), /sub\/b\.txt/);
  assert.match(zipFiles(root, { action: 'extract', path: 'out.zip', to: 'un' }), /extracted 3 entries/);
  assert.equal(fs.readFileSync(path.join(root, 'un', 'sub', 'b.txt'), 'utf8'), 'deep');
  assert.match(zipFiles(root, { action: 'create', path: '../escape.zip', text: 'x', name: 'x.txt' }), /must stay inside the work dir/);
  assert.match(zipFiles(root, { action: 'nope' }), /unknown action/);
  assert.match(zipFiles(root, { action: 'create', path: 'empty.zip' }), /nothing to zip/);
  ok('the zip tool works in the work dir, refuses to leave it, and names a bad action or an empty archive');
}

// 8. A hand-made archive with an entry that climbs out is refused at extract time.
{
  const evil = zipCreate([{ name: '../../etc/pwned', data: 'x' }]);
  fs.writeFileSync(path.join(root, 'evil.zip'), evil);
  const out = zipFiles(root, { action: 'extract', path: 'evil.zip', to: 'safe' });
  assert.match(out, /escapes the folder/);
  assert.ok(!fs.existsSync(path.join(root, '..', '..', 'etc', 'pwned')));
  ok('an archive whose entry escapes the folder is refused, and nothing is written outside');
}

// 9. The office tool writes both kinds and checks the extension.
{
  assert.match(makeOfficeFile(root, { kind: 'docx', path: 'd.docx', text: 'one\ntwo' }), /wrote d\.docx \(2 paragraphs/);
  assert.match(makeOfficeFile(root, { kind: 'xlsx', path: 's.xlsx', rows: [['a', 1]] }), /wrote s\.xlsx \(1 sheet/);
  assert.match(makeOfficeFile(root, { kind: 'docx', path: 'd.pdf', text: 'x' }), /has to end in \.docx or \.xlsx/);
  assert.match(makeOfficeFile(root, { kind: 'pptx', path: 'p.docx' }), /kind must be docx or xlsx/);
  assert.match(makeOfficeFile(root, { kind: 'docx', path: 'e.docx' }), /needs paragraphs/);
  assert.match(makeOfficeFile(root, { kind: 'xlsx', path: 'e.xlsx' }), /needs sheets/);
  assert.ok(fs.existsSync(path.join(root, 'd.docx')) && fs.existsSync(path.join(root, 's.xlsx')));
  ok('the office tool writes a docx and an xlsx, and names what it is missing');
}

// 10. Both tools are registered with the model.
{
  const m = await import('../agent.js');
  const names = m.TOOLS.map((t) => t.function.name);
  assert.ok(names.includes('zip_files') && names.includes('make_office_file'));
  console.log('tools ready: ' + m.TOOLS.length + ' plugins: ' + (m.pluginNames ? m.pluginNames().size : 0));
  ok('zip_files and make_office_file are registered with the model');
}

console.log('\noffice files: ' + n + ' checks passed');
