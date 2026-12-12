#!/usr/bin/env bash
# One command that turns a plain Codespace (one that was not created from .devcontainer) into the same
# browser host: it installs what is missing, installs the node deps, exports the environment the hub's
# browser code reads, and starts the display plus the live view.
#
#   bash scripts/codespace-bootstrap.sh                 set it up, start it, print the live view URL
#   bash scripts/codespace-bootstrap.sh --chrome https://example.com   also open that page in the browser
#   bash scripts/codespace-bootstrap.sh --no-env        do not touch ~/.bashrc
#
# Safe to run twice: every step checks first. Undo the environment block by deleting the lines between the
# two "# >>> codespace-browser" markers in ~/.bashrc.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
SUDO=""
if [ "$(id -u)" != "0" ]; then SUDO="sudo"; fi

WITH_CHROME=0
CHROME_URL=""
WRITE_ENV=1
while [ $# -gt 0 ]; do
  case "$1" in
    --chrome) WITH_CHROME=1; if [ $# -gt 1 ] && [ "${2#--}" = "$2" ]; then CHROME_URL="$2"; shift; fi ;;
    --no-chrome) WITH_CHROME=0 ;;
    --no-env) WRITE_ENV=0 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { printf '[codespace] %s\n' "$*"; }

# 1. node
if ! command -v node >/dev/null 2>&1; then echo "node is not on PATH; this repo needs Node 20 or newer" >&2; exit 1; fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then echo "node $NODE_MAJOR is too old; this repo needs Node 20 or newer" >&2; exit 1; fi
say "node $(node -v)"

# 2. what is missing
missing=()
command -v chromium >/dev/null 2>&1 || command -v chromium-browser >/dev/null 2>&1 || command -v google-chrome >/dev/null 2>&1 || missing+=(chromium)
command -v Xvfb >/dev/null 2>&1 || missing+=(xvfb)
command -v x11vnc >/dev/null 2>&1 || missing+=(x11vnc)
command -v tesseract >/dev/null 2>&1 || missing+=(tesseract-ocr)
{ command -v websockify >/dev/null 2>&1 || python3 -c 'import websockify' >/dev/null 2>&1; } || missing+=(websockify)
[ -d /usr/share/novnc ] || missing+=(novnc)

if [ "${#missing[@]}" -gt 0 ]; then
  say "installing: ${missing[*]}"
  export DEBIAN_FRONTEND=noninteractive
  $SUDO apt-get update -qq
  $SUDO apt-get install -y --no-install-recommends "${missing[@]}" fonts-noto-core fonts-noto-color-emoji procps curl ca-certificates
else
  say "browser packages already installed"
fi

# 3. node deps (puppeteer-core is what drives the browser; ws is used by the checks)
if [ ! -d node_modules/puppeteer-core ]; then
  say "installing node dependencies"
  npm install --no-audit --no-fund
else
  say "node dependencies present"
fi

# 4. environment: the hub's browser code reads these, and a new shell needs them too
CHROME_BIN="$(command -v chromium || command -v chromium-browser || command -v google-chrome || true)"
if [ -z "$CHROME_BIN" ]; then echo "chromium is still not installed; stop here" >&2; exit 1; fi
ENV_BLOCK="# >>> codespace-browser (added by scripts/codespace-bootstrap.sh) >>>
export DISPLAY=:1
export HUB_HEADFUL=1
export HUB_CHROME=$CHROME_BIN
export HUB_CHROMELIBS=/usr/lib/x86_64-linux-gnu
export HUB_CDP_URL=http://127.0.0.1:9222
export HUB_CDP_PORT=9222
export HUB_LIVE_PORT=6080
export HUB_VNC_PORT=5900
export HUB_BR=$ROOT/
export HUB_PROFILE=$ROOT/data/profile/main
export HUB_DATA=$ROOT/data
export HUB_WORK=$ROOT/work
# <<< codespace-browser <<<"
if [ "$WRITE_ENV" = 1 ]; then
  touch "$HOME/.bashrc"
  # replace an older block instead of stacking copies
  python3 - "$HOME/.bashrc" <<'PY'
import re, sys
p = sys.argv[1]
s = open(p, 'r', encoding='utf-8').read()
s = re.sub(r'# >>> codespace-browser.*?# <<< codespace-browser <<<\n?', '', s, flags=re.S)
open(p, 'w', encoding='utf-8').write(s.rstrip('\n') + '\n')
PY
  printf '%s\n' "$ENV_BLOCK" >> "$HOME/.bashrc"
  say "environment written to ~/.bashrc (new shells get it; this shell gets it below)"
fi
export DISPLAY=:1 HUB_HEADFUL=1 HUB_CHROME="$CHROME_BIN" HUB_CHROMELIBS=/usr/lib/x86_64-linux-gnu
export HUB_CDP_URL=http://127.0.0.1:9222 HUB_CDP_PORT=9222 HUB_LIVE_PORT=6080 HUB_VNC_PORT=5900
export HUB_BR="$ROOT/" HUB_PROFILE="$ROOT/data/profile/main" HUB_DATA="$ROOT/data" HUB_WORK="$ROOT/work"

# 5. the stack itself
if [ "$WITH_CHROME" = 1 ]; then
  bash .devcontainer/start-stack.sh --chrome ${CHROME_URL:+"$CHROME_URL"}
else
  bash .devcontainer/start-stack.sh
fi

# 6. what to do next
URL="$(bash .devcontainer/start-stack.sh --print-url)"
say "live view: $URL"
say "open the PORTS tab and make 6080 private (default) - the view is the whole desktop, so anyone with the"
say "link can drive the browser. For a public port set HUB_VNC_PASSWORD and re-run start-stack.sh."
say "check the whole stack: node codespace/selftest.mjs"
