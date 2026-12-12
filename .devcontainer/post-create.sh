#!/usr/bin/env bash
# Runs once when the Codespace is created: put a real Chromium, a virtual display, the VNC bridge and
# tesseract on the box, install the node deps, then start the stack so the live view is already up.
# Safe to run again; every step checks before it acts.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
SUDO=""
if [ "$(id -u)" != "0" ]; then SUDO="sudo"; fi

say() { printf '[post-create] %s\n' "$*"; }

say "installing the browser stack (chromium, xvfb, x11vnc, noVNC, tesseract)"
export DEBIAN_FRONTEND=noninteractive
$SUDO apt-get update -qq
$SUDO apt-get install -y --no-install-recommends \
  chromium \
  xvfb \
  x11vnc \
  novnc \
  websockify \
  tesseract-ocr \
  tesseract-ocr-eng \
  fonts-noto-core \
  fonts-noto-color-emoji \
  procps \
  xdg-utils \
  ca-certificates \
  curl

for bin in chromium Xvfb x11vnc tesseract; do
  if command -v "$bin" >/dev/null 2>&1; then say "$bin: $(command -v "$bin")"; else say "$bin: MISSING"; fi
done
if [ ! -d /usr/share/novnc ]; then say "noVNC web root missing at /usr/share/novnc"; fi

if [ -f "$ROOT/package.json" ] && [ ! -d "$ROOT/node_modules/puppeteer-core" ]; then
  say "installing node dependencies"
  (cd "$ROOT" && npm install --no-audit --no-fund)
fi

say "starting the display, the VNC bridge and the live view"
bash "$HERE/start-stack.sh" || say "stack did not start cleanly; run .devcontainer/start-stack.sh --status"
bash "$HERE/start-stack.sh" --print-url || true
say "done"
