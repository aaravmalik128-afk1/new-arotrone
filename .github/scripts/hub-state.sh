#!/usr/bin/env bash
# Hub state ko `hub-state` branch pe ek encrypted tarball ke roop me rakhna.
#
# Kyun: runner har run ke baad khatam ho jata hai. Jo hub seekhta hai - users/,
# memory, control.json, work dir - wo branch pe rehna chahiye, warna har restart
# khaali dimaag se shuru hota hai. Repo public hai, isliye file STATE_KEY se
# encrypted hai (wahi shape jo personal-agent me hai).
#
# Kaun chalata hai: workflow ka "Restore hub state" aur "Save hub state" step.
#   bash .github/scripts/hub-state.sh restore
#   bash .github/scripts/hub-state.sh save
#
# Keys (keys/tg, keys/nvidia) jaan-boojh ke archive me nahi hain - wo har run me
# GitHub secrets se bante hain.
set -euo pipefail

MODE="${1:-save}"
STATE_BRANCH="${STATE_BRANCH:-hub-state}"
STATE_TAR="${STATE_TAR:-hub-state.tar.gz}"
STATE_BLOB="${STATE_BLOB:-hub-state.tar.gz.enc}"
STATE_SHA="${STATE_SHA:-hub-state.sha256}"

# Script .github/scripts/ me hai: repo root uska ../.., aur hub ka base (data/,
# work/ yahan bante hain) repo root ka parent hai.
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
BASE="$(dirname "$REPO")"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

if [ -z "${STATE_KEY:-}" ]; then
  echo "::error title=STATE_KEY missing::STATE_KEY secret khaali hai; state encrypt nahi ho sakti."
  exit 1
fi

# Sirf ye teen cheezein state hain. br/, obs/, py/ installs hain (har run me
# dobara bante hain), keys/ secret hai.
pack() {
  local items=()
  [ -d "$BASE/data" ] && items+=(data)
  [ -d "$BASE/work" ] && items+=(work)
  [ -f "$BASE/runs.log" ] && items+=(runs.log)
  if [ ${#items[@]} -eq 0 ]; then echo "state: kuch nahi hai pack karne ko"; return 1; fi
  tar -czf "$TMP/$STATE_TAR" -C "$BASE" --sort=name --mtime='UTC 2020-01-01' \
    --owner=0 --group=0 --numeric-owner "${items[@]}"
}

case "$MODE" in
  restore)
    if git fetch --depth=1 origin "$STATE_BRANCH" 2>/dev/null && \
       git cat-file -e "FETCH_HEAD:$STATE_BLOB" 2>/dev/null; then
      git show "FETCH_HEAD:$STATE_BLOB" > "$TMP/state.enc"
      # Galat key ho to yahi step fail hota hai: chup-chaap khaali state se
      # shuru nahi karte, warna hub ka poora dimaag gum ho jata hai.
      openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 \
        -in "$TMP/state.enc" -out "$TMP/$STATE_TAR" -pass env:STATE_KEY
      tar -xzf "$TMP/$STATE_TAR" -C "$BASE"
      echo "state: $STATE_BRANCH branch se restore hui ($(du -sh "$TMP/$STATE_TAR" | cut -f1))"
    else
      echo "state: koi $STATE_BRANCH branch nahi - pehla run, khaali state"
    fi
    ;;

  save)
    if ! pack; then echo "state: save karne layak kuch nahi"; exit 0; fi
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt \
      -in "$TMP/$STATE_TAR" -out "$TMP/$STATE_BLOB" -pass env:STATE_KEY
    sha=$(sha256sum "$TMP/$STATE_TAR" | cut -d' ' -f1)
    printf '%s\n' "$sha" > "$TMP/$STATE_SHA"

    save_attempt() {
      blob=$(git hash-object -w "$TMP/$STATE_BLOB")
      sha_blob=$(git hash-object -w "$TMP/$STATE_SHA")
      parent=""
      if git fetch --depth=1 origin "$STATE_BRANCH" 2>/dev/null; then
        parent=$(git rev-parse FETCH_HEAD)
      fi
      if [ -n "$parent" ] && [ "$(git show "$parent:$STATE_SHA" 2>/dev/null || true)" = "$sha" ]; then
        echo "state: kuch nahi badla - commit nahi kiya"
        return 0
      fi
      export GIT_INDEX_FILE="$TMP/index"
      if [ -n "$parent" ]; then git read-tree "$parent"; else git read-tree --empty; fi
      git update-index --add --cacheinfo 100644,"$blob","$STATE_BLOB"
      git update-index --add --cacheinfo 100644,"$sha_blob","$STATE_SHA"
      tree=$(git write-tree)
      message="state: run ${GITHUB_RUN_ID:-local} $(date -u +%FT%TZ)"
      # Identity runner par set nahi hoti; naam yahan hi de dete hain, warna
      # commit-tree "empty ident name" par girta hai aur commit khaali reh jata hai.
      export GIT_AUTHOR_NAME="${GIT_AUTHOR_NAME:-aurotron}" GIT_AUTHOR_EMAIL="${GIT_AUTHOR_EMAIL:-aurotron@users.noreply.github.com}"
      export GIT_COMMITTER_NAME="${GIT_COMMITTER_NAME:-aurotron}" GIT_COMMITTER_EMAIL="${GIT_COMMITTER_EMAIL:-aurotron@users.noreply.github.com}"
      if [ -n "$parent" ]; then
        commit=$(git commit-tree "$tree" -p "$parent" -m "$message") || return 1
      else
        commit=$(git commit-tree "$tree" -m "$message") || return 1
      fi
      [ -n "$commit" ] || return 1
      git push --quiet origin "$commit:refs/heads/$STATE_BRANCH" || return 1
      echo "state: $STATE_BRANCH branch pe save ho gayi ($commit)"
    }

    for attempt in 1 2 3; do
      if save_attempt; then exit 0; fi
      echo "state push attempt $attempt fail - dobara"
      sleep 5
    done
    echo "::error title=state push failed::state $STATE_BRANCH branch pe push nahi hui; agla run purani state se shuru hoga."
    exit 1
    ;;

  *) echo "usage: $0 restore|save"; exit 2 ;;
esac
