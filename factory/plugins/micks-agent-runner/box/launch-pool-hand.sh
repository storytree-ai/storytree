#!/usr/bin/env bash
# Versioned in micks-agent-runner (ADR-1216 D4), from the copy the box ran from ~/storytree-lanes on 2026-11-03; it runs this
# plugin's own runner, so the box uses it only once the module switch names micks-agent-runner (ADR-1216 D5(e)).
# ADR-0955 bridge (2026-10-10, laptop session c71e017d): hand-dispatch pool lanes until the dispatcher lands.
# Starts one lane per increment named, in order, each after a free engine slot (the box-size cap `launch.mjs slots` reads) and a checkout update
# under the shared night-checkout.lock. Lanes run detached; lines go to pool-hand.status.
# Usage: launch-pool-hand.sh <increment> [...]      (run it detached: setsid nohup bash launch-pool-hand.sh … &)
set -u
R="$HOME/code/storytree03"; A="$R/factory/plugins/micks-agent-runner/src"
command -v node >/dev/null 2>&1 || PATH="$(ls -d "$HOME"/.nvm/versions/node/*/bin | sort -V | tail -n1):$PATH"
L=$(node "$A/lanes-folder.mjs") || exit
say() { echo "$(date -u +%FT%TZ) $*" >> "$L/pool-hand.status"; }
for inc in "$@"; do
  (
    flock 9
    while :; do
      slots=$(cd "$R" && node "$A/launch.mjs" slots)
      n=$(echo "$slots" | awk '{print $1}'); cap=$(echo "$slots" | awk '{print $NF}')
      case "$cap" in ''|*[!0-9]*) cap=6 ;; esac
      [ "${n:-99}" -lt "$cap" ] && break
      say "waiting for a slot ($n of $cap) before $inc"
      sleep 60
    done
    { cd "$R" && git fetch -q origin && git merge -q --ff-only origin/main && pnpm install --silent >/dev/null 2>&1; } || say "checkout update failed before $inc; the lane runs on the checkout as it is"
    { printf '# Pool lane (hand-dispatched, ADR-0955 bridge): %s\n\nYour increment: %s.\n\n' "$inc" "$inc"
      cat "$L/pool-notes-$inc.md" 2>/dev/null
      cat "$L/pool-common.md"; } > "$L/pool-$inc-brief.md"
    say "start $inc"
    ( cd "$R" && exec setsid nohup bash -c "bash '$L/run-lane.sh' '$L/pool-$inc-brief.md' '$L/pool-$inc.log' '$L/pool-$inc.err' '$HOME/code/storytree03-wt' '$L'; echo \"\$(date -u +%FT%TZ) end $inc exit \$?\" >> '$L/pool-hand.status'" >/dev/null 2>&1 < /dev/null ) 9>&- &
    sleep 30
  ) 9>"$L/pool-hand.lock"
done
say "dispatched: $*"
