// Office files and archives, in plain Node: no binaries, no dependencies.
//
// A zip is a container this hub can write and read itself, and a .docx or .xlsx is a zip of XML. So
// making one needs no LibreOffice, no npm package and no network - which matters because this box has
// none of those installed. The zip writer is the foundation: docx and xlsx are built on it.
// Adapted from an MIT-licensed agent design; the copyright and permission text is kept in
// THIRD-PARTY-NOTICES.md.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// ---- zip ----
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[i] = c;
  }
  return t;
})();

export function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

const dosTime = (d = new Date()) => ({
  time: ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff,
  date: (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff,
});

// entries: [{ name, data (string|Buffer), store? }]. Returns a Buffer.
export function zipCreate(entries = []) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const { time, date } = dosTime();
  for (const e of entries) {
    const name = String(e.name || '').replace(/^\/+/, '');
    if (!name) throw new Error('every zip entry needs a name');
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(String(e.data ?? ''), 'utf8');
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const deflated = e.store ? data : zlib.deflateRawSync(data, { level: 9 });
    const method = e.store ? 0 : 8;
    const body = e.store ? data : deflated;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);          // version needed
    local.writeUInt16LE(0x0800, 6);      // utf-8 names
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBuf, body);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);        // version made by
    central.writeUInt16LE(20, 6);        // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);        // extra
    central.writeUInt16LE(0, 32);        // comment
    central.writeUInt16LE(0, 34);        // disk
    central.writeUInt16LE(0, 36);        // internal attrs
    central.writeUInt32LE(0, 38);        // external attrs
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralBuf, end]);
}

// Read a zip back. Walks the central directory, so a truncated or hand-made file fails clearly.
// A hand-made or damaged archive must fail with a sentence, never with a RangeError from a short read.
export function zipRead(buf) {
  try {
    return zipReadInner(buf);
  } catch (e) {
    if (e instanceof RangeError) throw new Error('not a valid zip: a record points past the end of the file (' + String(e.message).slice(0, 60) + ')');
    throw e;
  }
}

function zipReadInner(buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  let eocd = -1;
  for (let i = b.length - 22; i >= 0 && i > b.length - 22 - 65536; i--) {
    if (b.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('not a zip: no end-of-central-directory record');
  const count = b.readUInt16LE(eocd + 10);
  let p = b.readUInt32LE(eocd + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('not a zip: bad central directory entry ' + i);
    const method = b.readUInt16LE(p + 10);
    const crc = b.readUInt32LE(p + 16);
    const compSize = b.readUInt32LE(p + 20);
    const size = b.readUInt32LE(p + 24);
    const nameLen = b.readUInt16LE(p + 28);
    const extraLen = b.readUInt16LE(p + 30);
    const commentLen = b.readUInt16LE(p + 32);
    const localOff = b.readUInt32LE(p + 42);
    const name = b.slice(p + 46, p + 46 + nameLen).toString('utf8');
    const lNameLen = b.readUInt16LE(localOff + 26);
    const lExtraLen = b.readUInt16LE(localOff + 28);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = b.slice(start, start + compSize);
    let data = null;
    try {
      data = method === 0 ? raw : method === 8 ? zlib.inflateRawSync(raw) : null;
    } catch {
      throw new Error('zip entry "' + name + '" is damaged: its compressed data does not inflate');
    }
    if (!data) throw new Error('zip entry "' + name + '" uses unsupported compression ' + method);
    if (crc32(data) !== crc) throw new Error('zip entry "' + name + '" failed its checksum');
    if (data.length !== size) throw new Error('zip entry "' + name + '" has the wrong size');
    out.push({ name, size, data });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

// ---- xml helpers ----
const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;')
  // control characters are not allowed in XML 1.0 and make Word refuse the file
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');

const CONTENT_TYPES_DOCX = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

// A .docx from a list of paragraphs. Each item is a string, or {text, style, bullet}.
// style: title | heading1 | heading2 | heading3 | quote | code. bullet: true.
export function makeDocx(paragraphs = []) {
  const styles = {
    title: '<w:pPr><w:pStyle w:val="Title"/></w:pPr>',
    heading1: '<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>',
    heading2: '<w:pPr><w:pStyle w:val="Heading2"/></w:pPr>',
    heading3: '<w:pPr><w:pStyle w:val="Heading3"/></w:pPr>',
    quote: '<w:pPr><w:pStyle w:val="Quote"/></w:pPr>',
    code: '<w:pPr><w:pStyle w:val="Code"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr></w:pPr>',
  };
  const paras = paragraphs.map((item) => {
    const p = typeof item === 'string' ? { text: item } : (item || {});
    const style = styles[p.style] || '';
    const bullet = p.bullet ? '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' : '';
    // a line break inside a paragraph is a <w:br/>, so multi-line text keeps its shape
    const runs = String(p.text ?? '').split('\n').map((line, i) => (i ? '<w:r><w:br/></w:r>' : '') + `<w:r><w:t xml:space="preserve">${esc(line)}</w:t></w:r>`).join('');
    return `<w:p>${bullet || style}${runs}</w:p>`;
  }).join('');
  const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:body>${paras}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body>
</w:document>`;
  // numbered lists need a numbering part; without it Word ignores the bullets
  const numbering = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="-"/><w:lvlJc w:val="left"/></w:lvl></w:abstractNum>
<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`;
  const docRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
</Relationships>`;
  const contentTypes = CONTENT_TYPES_DOCX.replace('</Types>',
    '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>\n</Types>');
  return zipCreate([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: ROOT_RELS },
    { name: 'word/document.xml', data: document },
    { name: 'word/numbering.xml', data: numbering },
    { name: 'word/_rels/document.xml.rels', data: docRels },
  ]);
}

// A .xlsx from {sheets: [{name, rows: [[cell, ...], ...]}]}. Numbers stay numbers, text is inline.
export function makeXlsx({ sheets = [] } = {}) {
  const list = (sheets.length ? sheets : [{ name: 'Sheet1', rows: [] }]).slice(0, 50);
  const sheetXml = list.map((s, i) => {
    const rows = (s.rows || []).map((row, r) => {
      const cells = (Array.isArray(row) ? row : [row]).map((v, c) => {
        const ref = colName(c) + (r + 1);
        if (v === null || v === undefined || v === '') return '';
        if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`;
        if (typeof v === 'boolean') return `<c r="${ref}" t="b"><v>${v ? 1 : 0}</v></c>`;
        return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
      }).join('');
      return `<row r="${r + 1}">${cells}</row>`;
    }).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
  });
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${
  list.map((s, i) => `<sheet name="${esc(safeSheetName(s.name, i))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')
}</sheets></workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
  list.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')
}</Relationships>`;
  const overrides = list.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('');
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
${overrides}
</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
  return zipCreate([
    { name: '[Content_Types].xml', data: contentTypes },
    { name: '_rels/.rels', data: rootRels },
    { name: 'xl/workbook.xml', data: workbook },
    { name: 'xl/_rels/workbook.xml.rels', data: wbRels },
    ...sheetXml.map((xml, i) => ({ name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: xml })),
  ]);
}

const colName = (n) => {
  let s = '';
  n += 1;
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
};

// Excel refuses these in a sheet name: 31 chars, and : \ / ? * [ ]
const safeSheetName = (name, i) => {
  const s = String(name || 'Sheet' + (i + 1)).replace(/[:\\/?*[\]]/g, '-').slice(0, 31).trim();
  return s || 'Sheet' + (i + 1);
};

// ---- the tools ----
const inside = (root, p) => {
  const abs = path.resolve(root, String(p || ''));
  if (!abs.startsWith(path.resolve(root) + path.sep) && abs !== path.resolve(root)) throw new Error('path must stay inside the work dir');
  return abs;
};

export function zipFiles(root, args = {}) {
  const action = String(args.action || 'create');
  try {
    if (action === 'create') {
      const target = inside(root, args.path || 'archive.zip');
      const files = Array.isArray(args.files) ? args.files : [];
      const folders = Array.isArray(args.folders) ? args.folders : [];
      const entries = [];
      const addFile = (abs, name) => {
        const st = fs.statSync(abs);
        if (st.isDirectory()) {
          for (const f of fs.readdirSync(abs)) addFile(path.join(abs, f), name ? name + '/' + f : f);
          return;
        }
        entries.push({ name: name || path.basename(abs), data: fs.readFileSync(abs) });
      };
      for (const f of files) addFile(inside(root, f), '');
      for (const d of folders) addFile(inside(root, d), path.basename(String(d)));
      if (args.text !== undefined) entries.push({ name: String(args.name || 'note.txt'), data: String(args.text) });
      if (!entries.length) return 'error: nothing to zip. Give files (paths in the work dir), folders, or text with a name.';
      fs.mkdirSync(path.dirname(target), { recursive: true });
      const buf = zipCreate(entries);
      fs.writeFileSync(target, buf);
      return 'wrote ' + path.relative(root, target) + ' (' + entries.length + ' entries, ' + buf.length + ' bytes): ' + entries.map((e) => e.name).slice(0, 40).join(', ');
    }
    if (action === 'list') {
      const src = inside(root, args.path || '');
      const items = zipRead(fs.readFileSync(src));
      return items.map((e) => e.name + '  ' + e.size + ' bytes').join('\n') || 'the archive is empty';
    }
    if (action === 'extract') {
      const src = inside(root, args.path || '');
      const dir = inside(root, args.to || path.basename(String(args.path || '')).replace(/\.zip$/i, '') || 'unzipped');
      const items = zipRead(fs.readFileSync(src));
      let n = 0;
      for (const e of items) {
        const dest = path.join(dir, e.name);
        if (!path.resolve(dest).startsWith(path.resolve(dir) + path.sep)) return 'error: the archive has an entry that escapes the folder (' + e.name + '); not extracting it';
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, e.data);
        n++;
      }
      return 'extracted ' + n + ' entries to ' + path.relative(root, dir);
    }
    return 'error: unknown action "' + action + '". Use create, list or extract.';
  } catch (e) {
    return 'error: ' + String(e.message || 'zip failed').slice(0, 240);
  }
}

export function makeOfficeFile(root, args = {}) {
  const kind = String(args.kind || 'docx').toLowerCase();
  try {
    const name = String(args.path || ('document.' + (kind === 'xlsx' ? 'xlsx' : 'docx')));
    const target = inside(root, name);
    if (!/\.(docx|xlsx)$/i.test(target)) return 'error: the file name has to end in .docx or .xlsx';
    fs.mkdirSync(path.dirname(target), { recursive: true });
    if (kind === 'xlsx') {
      const sheets = Array.isArray(args.sheets) ? args.sheets : [];
      if (!sheets.length && Array.isArray(args.rows)) sheets.push({ name: args.sheet_name || 'Sheet1', rows: args.rows });
      if (!sheets.length) return 'error: an xlsx needs sheets: [{name, rows: [[...]]}] or rows: [[...]]';
      const buf = makeXlsx({ sheets });
      fs.writeFileSync(target, buf);
      const cells = sheets.reduce((n, s) => n + (s.rows || []).reduce((m, r) => m + (Array.isArray(r) ? r.length : 1), 0), 0);
      return 'wrote ' + path.relative(root, target) + ' (' + sheets.length + ' sheet(s), ' + cells + ' cells, ' + buf.length + ' bytes)';
    }
    if (kind !== 'docx') return 'error: kind must be docx or xlsx';
    const paragraphs = Array.isArray(args.paragraphs) ? args.paragraphs : String(args.text || '').split('\n').filter((l) => l.trim());
    if (!paragraphs.length) return 'error: a docx needs paragraphs (strings, or {text, style, bullet}) or text';
    const buf = makeDocx(paragraphs);
    fs.writeFileSync(target, buf);
    return 'wrote ' + path.relative(root, target) + ' (' + paragraphs.length + ' paragraphs, ' + buf.length + ' bytes)';
  } catch (e) {
    return 'error: ' + String(e.message || 'could not make the file').slice(0, 240);
  }
}

export const TOOLS_OFFICE = [
  {
    type: 'function',
    function: {
      name: 'zip_files',
      description: 'Make a zip from files or folders in the work dir, list what is inside a zip, or extract one. Pure Node: no unzip program needed.',
      parameters: { type: 'object', properties: { action: { type: 'string', description: 'create, list or extract' }, path: { type: 'string', description: 'the .zip path' }, files: { type: 'array', items: { type: 'string' }, description: 'files to zip (work-dir paths)' }, folders: { type: 'array', items: { type: 'string' }, description: 'folders to zip, kept as a folder inside the archive' }, text: { type: 'string', description: 'text to add as one entry' }, name: { type: 'string', description: 'entry name for text' }, to: { type: 'string', description: 'folder to extract into' } }, required: ['action'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'make_office_file',
      description: 'Create a real .docx (Word) or .xlsx (Excel) file in the work dir. No LibreOffice needed: the file is built directly.',
      parameters: { type: 'object', properties: { kind: { type: 'string', description: 'docx or xlsx' }, path: { type: 'string', description: 'where to write it, ending in .docx or .xlsx' }, text: { type: 'string', description: 'docx: the text, one paragraph per line' }, paragraphs: { type: 'array', description: 'docx: strings, or {text, style: title|heading1|heading2|heading3|quote|code, bullet}' }, sheets: { type: 'array', description: 'xlsx: [{name, rows: [[cell, ...], ...]}]' }, rows: { type: 'array', description: 'xlsx: one sheet as rows of cells' }, sheet_name: { type: 'string', description: 'xlsx: name for the single sheet' } }, required: ['kind'] },
    },
  },
];
export const OFFICE_TOOL_NAMES = new Set(['zip_files', 'make_office_file']);
