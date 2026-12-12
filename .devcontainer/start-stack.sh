#!/usr/bin/env bash
# The browser stack for a Codespace: a virtual display (Xvfb), a VNC server on it (x11vnc), the noVNC
# web client that turns VNC into a page he can open on his phone (websockify), and optionally a Chromium
# on that display with its DevTools endpoint on 9222 for the OCR / DOM / challenge tools.
#
#   bash .devcontainer/start-stack.sh                 start display + VNC + live view
#   bash .devcontainer/start-stack.sh --chrome [URL]  also open Chromium on the display
#   bash .devcontainer/start-stack.sh --print-url     print the live view URL for this Codespace
#   bash .devcontainer/start-stack.sh --status        what is running right now
#   bash .devcontainer/start-stack.sh --stop          stop everything this script started
#   bash .devcontainer/start-stack.sh --quiet         only print problems
#
# Nothing here binds a public port by itself: the live view is a forwarded Codespace port, and it is
# private until he makes it public. If he does make it public, set HUB_VNC_PASSWORD first so the VNC
# server asks for a password instead of handing out the browser to whoever has the URL.
set -uo pipefail

DISP="${HUB_DISPLAY:-${DISPLAY:-:1}}"
DISPNUM="${DISP#:}"; DISPNUM="${DISPNUM%%.*}"
LIVE_PORT="${HUB_LIVE_PORT:-6080}"
VNC_PORT="${HUB_VNC_PORT:-5900}"
CDP_PORT="${HUB_CDP_PORT:-9222}"
NOVNC_WEB="${HUB_NOVNC_WEB:-/usr/share/novnc}"
RUN="${HUB_CODESPACE_RUN:-$HOME/.codespace-browser}"
LOGS="$RUN/logs"
PROFILE="${HUB_PROFILE:-$PWD/data/profile/main}"
CHROME="${HUB_CHROME:-}"
QUIET=0
ACTION=start
CHROME_URL=""

while [ $# -gt 0 ]; do
  case "$1" in
    --quiet) QUIET=1 ;;
    --print-url) ACTION=url ;;
    --status) ACTION=status ;;
    --stop) ACTION=stop ;;
    --chrome) ACTION=chrome; if [ $# -gt 1 ] && [ "${2#--}" = "$2" ]; then CHROME_URL="$2"; shift; fi ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

say() { [ "$QUIET" = 1 ] || printf '[stack] %s\n' "$*"; }
warn() { printf '[stack] %s\n' "$*" >&2; }
mkdir -p "$LOGS" "$RUN"

alive() { local f="$RUN/$1.pid"; [ -f "$f" ] && kill -0 "$(cat "$f")" 2>/dev/null; }
remember() { printf '%s\n' "$2" > "$RUN/$1.pid"; }

find_bin() { local n="$1"; shift; for c in "$@"; do if command -v "$c" >/dev/null 2>&1; then command -v "$c"; return 0; fi; done; return 1; }

port_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") >/dev/null 2>&1 && exec 3>&- && return 0 || return 1; }

live_url() {
  local host_suffix="${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
  if [ -n "${CODESPACE_NAME:-}" ]; then
    printf 'https://%s-%s.%s/vnc.html?autoconnect=1&resize=scale&path=websockify\n' "$CODESPACE_NAME" "$LIVE_PORT" "$host_suffix"
  else
    printf 'http://127.0.0.1:%s/vnc.html?autoconnect=1&resize=scale&path=websockify\n' "$LIVE_PORT"
  fi
}

start_xvfb() {
  if [ -e "/tmp/.X11-unix/X$DISPNUM" ] && [ -z "$(pgrep -f "Xvfb $DISP " 2>/dev/null)" ]; then
    # a killed server leaves its socket behind and Xvfb then refuses that number for good
    rm -f "/tmp/.X$DISPNUM-lock" "/tmp/.X11-unix/X$DISPNUM" 2>/dev/null || true
  fi
  if pgrep -f "Xvfb $DISP " >/dev/null 2>&1; then say "display $DISP already up"; return 0; fi
  local xvfb; xvfb="$(find_bin Xvfb Xvfb)" || { warn "Xvfb not installed"; return 1; }
  nohup "$xvfb" "$DISP" -screen 0 1366x900x24 -nolisten tcp >"$LOGS/xvfb.log" 2>&1 &
  remember xvfb $!
  for _ in $(seq 1 40); do [ -e "/tmp/.X11-unix/X$DISPNUM" ] && { say "display $DISP up"; return 0; }; sleep 0.25; done
  warn "Xvfb did not create /tmp/.X11-unix/X$DISPNUM (see $LOGS/xvfb.log)"
  return 1
}

start_x11vnc() {
  if pgrep -f "x11vnc .*-display $DISP" >/dev/null 2>&1; then say "x11vnc already up on $VNC_PORT"; return 0; fi
  local bin; bin="$(find_bin x11vnc x11vnc)" || { warn "x11vnc not installed"; return 1; }
  local auth=(-nopw)
  if [ -n "${HUB_VNC_PASSWORD:-}" ]; then
    "$bin" -storepasswd "$HUB_VNC_PASSWORD" "$RUN/vncpass" >/dev/null 2>&1
    chmod 600 "$RUN/vncpass"
    auth=(-rfbauth "$RUN/vncpass")
  fi
  # -localhost: the VNC port is reachable only from inside the container. websockify is the one door out.
  nohup "$bin" -display "$DISP" -rfbport "$VNC_PORT" -localhost -forever -shared -noxdamage -repeat "${auth[@]}" >"$LOGS/x11vnc.log" 2>&1 &
  remember x11vnc $!
  for _ in $(seq 1 40); do port_open "$VNC_PORT" && { say "x11vnc up on $VNC_PORT"; return 0; }; sleep 0.25; done
  warn "x11vnc did not open port $VNC_PORT (see $LOGS/x11vnc.log)"
  return 1
}

start_websockify() {
  if port_open "$LIVE_PORT"; then say "live view already serving on $LIVE_PORT"; return 0; fi
  if [ ! -d "$NOVNC_WEB" ]; then warn "noVNC web root not found at $NOVNC_WEB"; return 1; fi
  local cmd=()
  if command -v websockify >/dev/null 2>&1; then cmd=(websockify)
  elif python3 -c 'import websockify' >/dev/null 2>&1; then cmd=(python3 -m websockify)
  else warn "websockify not installed"; return 1; fi
  # 0.0.0.0 so the Codespaces port forwarder can reach it; the port itself is private until he says otherwise
  nohup "${cmd[@]}" --web="$NOVNC_WEB" "0.0.0.0:$LIVE_PORT" "127.0.0.1:$VNC_PORT" >"$LOGS/websockify.log" 2>&1 &
  remember websockify $!
  for _ in $(seq 1 60); do port_open "$LIVE_PORT" && { say "live view on $LIVE_PORT"; return 0; }; sleep 0.25; done
  warn "websockify did not open port $LIVE_PORT (see $LOGS/websockify.log)"
  return 1
}

start_chrome() {
  if port_open "$CDP_PORT"; then say "chrome already listening on $CDP_PORT"; return 0; fi
  local bin="$CHROME"
  [ -n "$bin" ] && [ -x "$bin" ] || bin="$(find_bin chromium chromium-browser google-chrome google-chrome-stable)" || { warn "no chromium on this box"; return 1; }
  mkdir -p "$PROFILE"
  local url="${CHROME_URL:-about:blank}"
  # ordinary desktop flags: no stealth switches, no forced headless. The window is what the live view shows.
  nohup env DISPLAY="$DISP" "$bin" \
    --no-sandbox --disable-dev-shm-usage --no-first-run --no-default-browser-check \
    --window-size=1366,900 --window-position=0,0 --lang=en-US \
    --user-data-dir="$PROFILE" --remote-debugging-port="$CDP_PORT" --remote-debugging-address=127.0.0.1 \
    "$url" >"$LOGS/chrome.log" 2>&1 &
  remember chrome $!
  for _ in $(seq 1 80); do port_open "$CDP_PORT" && { say "chrome on display $DISP, devtools on $CDP_PORT"; return 0; }; sleep 0.25; done
  warn "chrome did not open its devtools port $CDP_PORT (see $LOGS/chrome.log)"
  return 1
}

status() {
  local name
  for name in xvfb x11vnc websockify chrome; do
    if alive "$name"; then say "$name: running (pid $(cat "$RUN/$name.pid"))"; else say "$name: not running"; fi
  done
  say "display $DISP: $([ -e "/tmp/.X11-unix/X$DISPNUM" ] && echo socket present || echo no socket)"
  say "live view port $LIVE_PORT: $(port_open "$LIVE_PORT" && echo open || echo closed)"
  say "devtools port $CDP_PORT: $(port_open "$CDP_PORT" && echo open || echo closed)"
  say "logs: $LOGS"
}

stop_all() {
  local name
  for name in chrome websockify x11vnc xvfb; do
    if alive "$name"; then kill "$(cat "$RUN/$name.pid")" 2>/dev/null && say "stopped $name"; fi
    rm -f "$RUN/$name.pid"
  done
}

case "$ACTION" in
  url) live_url; exit 0 ;;
  status) status; exit 0 ;;
  stop) stop_all; exit 0 ;;
  chrome)
    start_xvfb || exit 1
    start_x11vnc || exit 1
    start_websockify || exit 1
    start_chrome || exit 1
    ;;
  start)
    start_xvfb || exit 1
    start_x11vnc || exit 1
    start_websockify || exit 1
    ;;
esac

live_url > "$RUN/live-url"
if [ "$QUIET" = 0 ]; then
  say "live view: $(cat "$RUN/live-url")"
  say "in VS Code: PORTS tab -> $LIVE_PORT -> open in browser, or scan the forwarded URL on the phone"
fi
