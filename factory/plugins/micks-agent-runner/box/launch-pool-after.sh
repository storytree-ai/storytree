#!/usr/bin/env bash
# Versioned in micks-agent-runner (ADR-1216 D4), from the copy the box ran from ~/storytree-lanes on 2026-11-03; it runs this
# plugin's own runner, so the box uses it only once the module switch names micks-agent-runner (ADR-1216 D5(e)).
# ADR-0955 bridge (2026-10-10, laptop session c71e017d): start a pool lane once the increment it waits on has closed.
# Usage: launch-pool-after.sh <waited-on> <increment> [<waited-on> <increment> ...]   (run it detached)
# Each pair is watched on its own, every 5 minutes for up to 12 hours; on close it calls launch-pool-hand.sh <increment>.
# The lane itself reads its waits and ends without building if the close was not a landing it can build on.
set -u
R="$HOME/code/storytree03"
command -v node >/dev/null 2>&1 || PATH="$(ls -d "$HOME"/.nvm/versions/node/*/bin | sort -V | tail -n1):$PATH"
L=$(node "$R/factory/plugins/micks-agent-runner/src/lanes-folder.mjs") || exit
say() { echo "$(date -u +%FT%TZ) $*" >> "$L/pool-hand.status"; }
while [ $# -ge 2 ]; do
  dep="$1"; inc="$2"; shift 2
  (
    say "after: $inc waits for $dep to close"
    for _ in $(seq 1 144); do
      if (cd "$R" && pnpm -s storytree library read "$dep" 2>/dev/null) | grep -q '^status: closed'; then
        say "after: $dep closed; dispatching $inc"
        exec bash "$L/launch-pool-hand.sh" "$inc"
      fi
      sleep 300
    done
    say "after: gave up on $inc ($dep still open after 12 h)"
  ) < /dev/null > /dev/null 2>&1 &
done
wait
