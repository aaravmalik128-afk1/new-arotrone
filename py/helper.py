import sys, json, os, sqlite3, time
cmd = sys.argv[1]; a = sys.argv[2:]
def out(x): print(x if isinstance(x, str) else json.dumps(x, ensure_ascii=False))
if cmd == 'trafilatura':  # url -> clean main text
    import trafilatura
    d = trafilatura.fetch_url(a[0]);
    if not d: out('ERROR: could not download'); sys.exit(0)
    t = trafilatura.extract(d, include_links=True, include_tables=True, output_format='markdown') or ''
    out(t[:int(a[1]) if len(a) > 1 else 12000] or 'ERROR: no main text found')
elif cmd == 'markitdown':  # file path or url -> markdown
    from markitdown import MarkItDown
    r = MarkItDown(enable_plugins=False).convert(a[0]); out((r.text_content or '')[:int(a[1]) if len(a) > 1 else 12000])
elif cmd == 'pdf':  # pdf <info|split|merge|compress> <file> [more]
    # pypdf, installed into /home/container/py/lib by py/setup.sh (outside app/, so a restart keeps it)
    from pypdf import PdfReader, PdfWriter
    root = os.path.realpath(os.environ.get('HUB_WORK', '/home/container/work'))
    def inside(x):
        f = os.path.realpath(x)
        if not f.startswith(root + os.sep):
            out('ERROR: path must stay inside the work dir'); sys.exit(0)
        return f
    def need(x):
        f = inside(x)
        if not os.path.exists(f):
            out('ERROR: no such file in the work dir: ' + os.path.basename(str(x))); sys.exit(0)
        return f
    op = a[0]
    def pages_of(ranges, n):
        keep = []
        for part in str(ranges).split(','):
            part = part.strip()
            if not part: continue
            if '-' in part:
                lo, hi = part.split('-', 1); lo = int(lo or 1); hi = int(hi or n)
            else:
                lo = hi = int(part)
            if lo < 1 or hi > n or lo > hi:
                out(f'ERROR: page range {part} is outside 1-{n}'); sys.exit(0)
            keep.extend(range(lo - 1, hi))
        return keep
    if op == 'info':
        f = need(a[1]); r = PdfReader(f)
        md = r.metadata or {}
        out({'file': os.path.basename(f), 'pages': len(r.pages), 'encrypted': bool(r.is_encrypted),
             'title': str(md.get('/Title') or ''), 'producer': str(md.get('/Producer') or ''),
             'bytes': os.path.getsize(f),
             'first_page': f'{float(r.pages[0].mediabox.width):.0f}x{float(r.pages[0].mediabox.height):.0f}'})
    elif op == 'split':
        f = need(a[1]); r = PdfReader(f); n = len(r.pages)
        keep = pages_of(a[2] if len(a) > 2 else '', n) if len(a) > 2 and a[2] else list(range(n))
        made = []
        for i, idx in enumerate(keep):
            w = PdfWriter(); w.add_page(r.pages[idx])
            name = os.path.join(root, 'split-' + str(i + 1) + '.pdf')
            with open(name, 'wb') as fh: w.write(fh)
            made.append(os.path.basename(name))
        out(f'split {n} pages into {len(made)} files: ' + ', '.join(made) + ' (1 page each)')
    elif op == 'merge':
        files = [need(x) for x in a[1:]]
        if len(files) < 2:
            out('ERROR: merge needs at least two files'); sys.exit(0)
        w = PdfWriter(); total = 0
        for f in files:
            r = PdfReader(f)
            for pg in r.pages: w.add_page(pg); total += 1
        name = os.path.join(root, 'merged.pdf')
        with open(name, 'wb') as fh: w.write(fh)
        out(f'merged {len(files)} files into merged.pdf, {total} pages, {os.path.getsize(name)} bytes')
    elif op == 'compress':
        f = need(a[1]); r = PdfReader(f); w = PdfWriter()
        for pg in r.pages:
            try: pg.compress_content_streams()
            except Exception: pass
            w.add_page(pg)
        try: w.compress_identical_objects(remove_identicals=True, remove_orphans=True)
        except Exception: pass
        try: w.add_metadata({'/Producer': 'Arow'})
        except Exception: pass
        name = inside(os.path.join(root, os.path.basename(f).rsplit('.', 1)[0] + '-small.pdf'))
        with open(name, 'wb') as fh: w.write(fh)
        before, after = os.path.getsize(f), os.path.getsize(name)
        pct = 0 if not before else round(100 - after * 100.0 / before)
        out(f'compressed {os.path.basename(f)} from {before} to {after} bytes ({pct}% smaller), saved as {os.path.basename(name)}')
    else:
        out('ERROR: action must be info, split, merge or compress')

elif cmd == 'ocr':  # ocr <image|pdf> [pages]
    # RapidOCR (onnxruntime, pure wheels, no root): a real OCR engine on the box for the languages its
    # bundled models cover (Chinese + English by default). Hindi/Devanagari needs a different model, so
    # this never claims a language it cannot read - it returns the boxes and the text it actually got.
    # A scanned PDF is rendered to pictures with PyMuPDF (also a wheel, no root) and every page is read.
    import json as _j
    from rapidocr_onnxruntime import RapidOCR
    root = os.path.realpath(os.environ.get('HUB_WORK', '/home/container/work'))
    f = os.path.realpath(a[0])
    if not f.startswith(root + os.sep):
        out('ERROR: path must stay inside the work dir'); sys.exit(0)
    if not os.path.exists(f):
        out('ERROR: no such file in the work dir: ' + os.path.basename(a[0])); sys.exit(0)
    engine = RapidOCR()

    def read_one(p):
        res, _el = engine(p)
        lines = []
        for box, text, score in (res or []):
            ys = [q[1] for q in box]; xs = [q[0] for q in box]
            lines.append({'text': text, 'score': round(float(score), 3), 'y': int(min(ys)), 'x': int(min(xs))})
        lines.sort(key=lambda r: (r['y'], r['x']))
        return lines

    if f.lower().endswith('.pdf'):
        import fitz
        doc = fitz.open(f)
        want = int(a[1]) if len(a) > 1 and str(a[1]).isdigit() else len(doc)
        pages = max(1, min(want, 12, len(doc)))
        got = []
        for i in range(pages):
            p = '/tmp/ocrp-%d-%d.png' % (os.getpid(), i)
            doc[i].get_pixmap(dpi=200).save(p)
            lines = read_one(p)
            try:
                os.remove(p)
            except OSError:
                pass
            got.append({'page': i + 1, 'lines': len(lines), 'text': '\n'.join(r['text'] for r in lines)})
        total = sum(g['lines'] for g in got)
        out(_j.dumps({'file': os.path.basename(f), 'pages': pages, 'of_pages': len(doc), 'lines': total,
                      'text': '\n\n'.join('--- page %d ---\n%s' % (g['page'], g['text']) for g in got)}, ensure_ascii=False))
        sys.exit(0)
    lines = read_one(f)
    if not lines:
        out('no text found in ' + os.path.basename(f))
        sys.exit(0)
    out(_j.dumps({'file': os.path.basename(f), 'lines': len(lines),
                  'text': '\n'.join(r['text'] for r in lines),
                  'detail': lines[:60]}, ensure_ascii=False))

elif cmd == 'pdftext':  # pdftext <file> [maxchars] - the text layer, page by page
    # PyMuPDF reads the text layer of a digital PDF without any OCR, so a text PDF comes back exact and
    # a scan comes back empty with the reason instead of invented words.
    import fitz
    root = os.path.realpath(os.environ.get('HUB_WORK', '/home/container/work'))
    f = os.path.realpath(a[0])
    if not f.startswith(root + os.sep):
        out('ERROR: path must stay inside the work dir'); sys.exit(0)
    if not os.path.exists(f):
        out('ERROR: no such file in the work dir: ' + os.path.basename(a[0])); sys.exit(0)
    doc = fitz.open(f)
    cap = int(a[1]) if len(a) > 1 and str(a[1]).isdigit() else 12000
    parts = ['--- page %d ---\n%s' % (i + 1, p.get_text().strip()) for i, p in enumerate(doc)]
    txt = '\n\n'.join(parts)
    out(txt[:cap] if txt.strip().replace('-', '').strip() else 'no text layer in this PDF (%d pages): it is a scan, so run ocr on it' % len(doc))

elif cmd == 'notes':
    db = sqlite3.connect(os.environ.get('HUB_NOTES', '/home/container/data/notes.db')); db.execute('create virtual table if not exists n using fts5(title, body, tags)'); db.execute('create table if not exists m(id integer primary key, ts text)')
    op = a[0]
    if op == 'add':
        c = db.execute('insert into n(title,body,tags) values(?,?,?)', (a[1], a[2], a[3] if len(a) > 3 else '')); db.execute('insert into m values(?,?)', (c.lastrowid, time.strftime('%Y-%m-%d %H:%M'))); db.commit(); out(f'saved note #{c.lastrowid}')
    elif op == 'search':
        q = ' OR '.join('"' + w.replace('"', '') + '"' for w in a[1].split()); rows = db.execute('select rowid,title,snippet(n,1,"[","]","...",20) from n where n match ? order by rank limit 10', (q,)).fetchall(); out(rows or 'no notes found')
    elif op == 'list':
        out(db.execute('select n.rowid,n.title,m.ts from n left join m on m.id=n.rowid order by n.rowid desc limit 20').fetchall() or 'no notes')
    elif op == 'get':
        out(db.execute('select title,body,tags from n where rowid=?', (int(a[1]),)).fetchall() or 'not found')
    elif op == 'delete':
        db.execute('delete from n where rowid=?', (int(a[1]),)); db.execute('delete from m where id=?', (int(a[1]),)); db.commit(); out('deleted')

elif cmd == 'farm':  # browser registry: touch <id> <bytes> <meta json> | list | set <id> <field> <value> | get <id>
    db = sqlite3.connect(os.environ.get('HUB_NOTES', '/home/container/data/notes.db').replace('notes.db', 'farm.db'))
    db.execute('create table if not exists browsers(id text primary key, engine text, purpose text, sites text, last_used text, last_run text, state_version integer default 0, state_bytes integer default 0, created text)')
    op = a[0]
    if op == 'touch':
        meta = json.loads(a[3]) if len(a) > 3 and a[3] else {}; now = time.strftime('%Y-%m-%d %H:%M:%S')
        db.execute('insert or ignore into browsers(id,created) values(?,?)', (a[1], now))
        db.execute('update browsers set last_used=?, state_version=state_version+1, state_bytes=?, engine=coalesce(?,engine), sites=coalesce(?,sites), last_run=coalesce(?,last_run) where id=?', (now, int(a[2]), meta.get('engine'), ','.join(meta['sites']) if meta.get('sites') is not None else None, meta.get('run'), a[1])); db.commit(); out('ok')
    elif op == 'set':
        if a[2] not in ('purpose', 'engine', 'sites'): out('ERROR bad field'); sys.exit(0)
        db.execute('insert or ignore into browsers(id,created) values(?,?)', (a[1], time.strftime('%Y-%m-%d %H:%M:%S'))); db.execute(f'update browsers set {a[2]}=? where id=?', (a[3], a[1])); db.commit(); out('ok')
    elif op == 'list':
        out([dict(zip(['id', 'engine', 'purpose', 'logged_in_sites', 'last_used', 'state_version', 'state_bytes'], r)) for r in db.execute('select id,engine,purpose,sites,last_used,state_version,state_bytes from browsers order by id')] or 'registry empty')
    elif op == 'get':
        out(db.execute('select * from browsers where id=?', (a[1],)).fetchall() or 'not found')
