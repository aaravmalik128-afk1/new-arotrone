#!/bin/bash
# background setup of python libs + yt-dlp into /home/container/py (no root, no system pip). Retries on network errors. Log: py/setup.log
B=/home/container; P=$B/py; mkdir -p $P/lib $B/data; L=$P/setup.log; exec >>$L 2>&1
[ -f $P/.ok6 ] && { echo "pysetup already complete"; exit 0; }
echo "== $(date) start"
export PYTHONPATH=$P/lib TMPDIR=$B/pytmp; mkdir -p $B/pytmp
python3 -m pip --version >/dev/null 2>&1 || { curl -sfL -m 60 -o $P/get-pip.py https://bootstrap.pypa.io/get-pip.py && python3 $P/get-pip.py --target $P/lib --no-warn-script-location --break-system-packages 2>&1 | tail -1; }
wheels() { # pipspec: resolve, then download every wheel with resumable curl (Altare cuts big downloads at ~6 MB), keep in $P/wh
  mkdir -p $P/wh; python3 -m pip install --dry-run --report $P/r.json --no-warn-script-location --break-system-packages "$1" >/dev/null 2>&1 || return
  python3 -c "import json;[print(i['download_info']['url']) for i in json.load(open('$P/r.json'))['install']]" | while read u; do f=$P/wh/$(basename "${u%%#*}"); for i in $(seq 1 25); do curl -sfL -C - --retry 3 -m 120 -o "$f" "$u" && break; sleep 2; done; done
}
inst() { # module pipspec
  python3 -c "import $1" 2>/dev/null && { echo "$1 ok (present)"; return; }
  wheels "$2"
  for i in 1 2 3 4; do python3 -m pip install --target $P/lib --find-links $P/wh --upgrade --no-warn-script-location --break-system-packages --no-cache-dir --retries 8 --default-timeout 60 "$2" 2>&1 | tail -2; python3 -c "import $1" 2>/dev/null && { echo "$1 ok"; return; }; echo "$1 retry $i"; sleep 5; done; echo "$1 FAILED"
}
inst trafilatura trafilatura
inst markitdown "markitdown[pdf,docx,pptx]"
inst pypdf pypdf
inst rapidocr_onnxruntime rapidocr-onnxruntime
inst pymupdf pymupdf
[ -x $P/yt-dlp ] && echo "yt-dlp ok (present)" || { curl -sfL -m 120 -o $P/yt-dlp https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux && chmod +x $P/yt-dlp && $P/yt-dlp --version && echo "yt-dlp ok"; }
python3 -c "import sqlite3;d=sqlite3.connect(':memory:');d.execute('create virtual table t using fts5(a)');print('fts5 ok')"
python3 -c "import trafilatura,markitdown,pypdf,rapidocr_onnxruntime,fitz" 2>/dev/null && { touch $P/.ok6; rm -rf $P/wh $B/pytmp; }
echo "== done $(date)"
