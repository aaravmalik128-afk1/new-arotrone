#!/bin/sh
# Join a new server to the hub as a worker. Run ON THE NEW SERVER.
#   HUB_URL=http://hub-host:25619 WORKER_TOKEN=<token> sh join-worker.sh <label>
# One command, no npm install: worker.mjs only needs node 18+ (global fetch).
set -e
HUB_URL="${HUB_URL:?set HUB_URL}"
WORKER_TOKEN="${WORKER_TOKEN:?set WORKER_TOKEN}"
LABEL="${1:-$(hostname)}"
SRC="${WORKER_SRC:-https://raw.githubusercontent.com/example-org/ai-hub/main/worker.mjs}"
D="$HOME/arow-worker"
mkdir -p "$D"
if ! command -v node >/dev/null 2>&1; then echo "node not found: install node 18+ first"; exit 1; fi
curl -sfL -o "$D/worker.mjs" "$SRC" || { echo "could not fetch worker.mjs from $SRC"; exit 1; }
cat > "$D/env" <<EOF
HUB_URL=$HUB_URL
WORKER_TOKEN=$WORKER_TOKEN
WORKER_LABEL=$LABEL
EOF
chmod 600 "$D/env"
cd "$D"
if [ -f worker.pid ] && kill -0 "$(cat worker.pid)" 2>/dev/null; then echo "already running pid $(cat worker.pid)"; exit 0; fi
set -a; . "$D/env"; set +a
nohup node "$D/worker.mjs" >> "$D/worker.log" 2>&1 &
echo $! > worker.pid
sleep 3
echo "started pid $(cat worker.pid) as $LABEL; log: $D/worker.log"
head -3 "$D/worker.log" 2>/dev/null || true
