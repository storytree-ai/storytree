#!/usr/bin/env bash
# The Mint box's factory health (increment_c2f2555808ec, contract 7.9): records the tests of factory plugins the
# checkout lacks as their stories' verified health once per factory and storytree commit, so nobody runs
# `pnpm check:factory-health` by hand. The voice committer's tick (voice-commit.service) pulls the factory clone to main,
# and the box's refresh moves the storytree checkout the factory's `storytree` link names to storytree's main; this, on
# factory-health.timer, notices either new commit and records it, so a storytree merge that breaks a plugin's tests is
# seen within one tick of landing (increment_171ee3fc5a9e). It runs from its own checkout of storytree's main (factory-health.service
# fetches it), never from a lane's.
#   - An unchanged factory and storytree cost nothing more than the telling: the last pair recorded is kept in
#     factory-health.last, and a tick at the same pair stops before locking anything.
#   - A new one is recorded with --unrecorded, under the machine's heavy-run lock (the runner's own micks-dev-loop
#     plugin's, which plain node starts), so a plugin the library already holds
#     at that commit (a hand run, an earlier tick that recorded part of it) is not run again.
#   - The recording runs under `timeout` inside the lock's holder, so its limit (STORYTREE_FACTORY_HEALTH_LIMIT, sixty minutes)
#     starts once the lock is taken: a hung recording is ended with what it started, the lock is let go, and the next tick tries again.
#   - The commit is kept only when the recording succeeds: a run that left no report is tried again on the next tick.
# First, every tick, it tells the owner by FYI each verdict turn CI's role could not (CI may write only health, 3.20):
# `storytree health tell`, as the library's owner, on the answer to question_67e971f31102 (option A). A telling that
# fails is said in the log and tried again on the next tick, which looks back twelve hours; it never stops the recording.
# Then, from the same checkout, the transcript retention pass (contract 7.22): `storytree session prune-transcripts` deletes
# the raw transcript records stored more than 180 days ago. A pass that fails is said in the log and tried again on the next tick.
set -euo pipefail
command -v node >/dev/null || PATH="$(ls -d "$HOME"/.nvm/versions/node/*/bin | sort -V | tail -n1):$PATH"
if command -v pnpm >/dev/null; then PNPM=(pnpm); else PNPM=("$(dirname "$(command -v node)")/corepack" pnpm); fi

RUNNER=$(cd "$(dirname "$0")/../../.." && pwd)
FACTORY=${STORYTREE_FACTORY:-$HOME/.storytree/your-factory}
lanes() { node "$RUNNER/factory/plugins/micks-agent-runner/src/lanes-folder.mjs"; }
LAST=${STORYTREE_FACTORY_HEALTH_LAST:-$(lanes)/factory-health/factory-health.last}
LIMIT=${STORYTREE_FACTORY_HEALTH_LIMIT:-60m}

cd "$RUNNER"
"${PNPM[@]}" install --frozen-lockfile --prefer-offline >/dev/null
# The telling runs from the box's approved checkout, ~/code/storytree03 by default (contract 7.18): storytree
# approves one checkout of a project per machine (ADR-0942), and this runner, cloned for the service, is not it.
TELL_FROM=${STORYTREE_TELL_FROM:-$HOME/code/storytree03}
if [ -d "$TELL_FROM" ]; then
  (cd "$TELL_FROM" && "${PNPM[@]}" -s storytree health tell) || echo "factory-health: telling the verdict turns CI could not failed; the next tick tries again"
  (cd "$TELL_FROM" && "${PNPM[@]}" -s storytree session prune-transcripts) || echo "factory-health: the transcript retention pass (storytree session prune-transcripts) failed; the next tick tries again"
  BACKUPS=${STORYTREE_LIBRARY_BACKUPS:-$HOME/storytree-lanes/library-backups}
  PRUNE_LAST=${STORYTREE_ACTIVITY_PRUNE_LAST:-$(lanes)/factory-health/activity-prune.last}
  PRUNE_LOG=${STORYTREE_ACTIVITY_PRUNE_LOG:-$(lanes)/factory-health/activity-prune.log}
  backup=$(node -e '
    const fs = require("fs"), path = require("path");
    const dir = process.argv[1];
    const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => /^[0-9]{8}T[0-9]{9}Z-[0-9a-f]{8}$/.test(n) && fs.existsSync(path.join(dir, n, "uploaded.json"))).sort() : [];
    const name = names[names.length - 1];
    if (!name) process.exit(0);
    const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, name, f), "utf8"));
    const holds = (read("manifest.json").databases || []).some((d) => d.name === "storytree-activity");
    const at = Date.parse(read("uploaded.json").at);
    if (holds && Date.now() - at <= 24 * 3600 * 1000) console.log(name);
  ' "$BACKUPS" 2>/dev/null) || backup=""
  if [ -z "$backup" ]; then
    echo "factory-health: the activity prune waits for a backup holding the activity log, uploaded within a day"
  else
    due=$(node -e '
      const fs = require("fs");
      const [file, backup] = process.argv.slice(1);
      if (!fs.existsSync(file)) { console.log("yes"); process.exit(0); }
      const [at, last] = fs.readFileSync(file, "utf8").trim().split(" ");
      const old = Date.now() - Date.parse(at) >= 7 * 24 * 3600 * 1000;
      console.log(last !== backup && (old || Number.isNaN(Date.parse(at))) ? "yes" : "no");
    ' "$PRUNE_LAST" "$backup" 2>/dev/null) || due="yes"
    if [ "$due" = "yes" ]; then
      if tally=$(cd "$TELL_FROM" && "${PNPM[@]}" -s storytree activity prune --apply --project storytree); then
        mkdir -p "$(dirname "$PRUNE_LOG")" "$(dirname "$PRUNE_LAST")"
        now=$(date -u +%Y-%m-%dT%H:%M:%SZ)
        printf '%s activity prune after backup %s\n%s\n' "$now" "$backup" "$tally" >> "$PRUNE_LOG"
        echo "$now $backup" > "$PRUNE_LAST"
        echo "factory-health: the activity prune ran after backup $backup"
      else
        echo "factory-health: the activity prune (storytree activity prune --apply) failed; the next tick tries again"
      fi
    fi
  fi
else
  echo "factory-health: no storytree checkout at $TELL_FROM to tell the verdict turns CI could not from; the next tick tries again"
fi

[ -d "$FACTORY/.git" ] || { echo "factory-health: no factory clone at $FACTORY, so nothing to record"; exit 0; }
commit=$(git -C "$FACTORY" rev-parse HEAD)
# The same pair factory-run.mjs's factoryCommit writes in each note, so a recording at it is not run again.
if [ -e "$FACTORY/storytree/.git" ]; then commit="$commit with storytree $(git -C "$FACTORY/storytree" rev-parse HEAD)"; fi
if [ -f "$LAST" ] && [ "$(cat "$LAST")" = "$commit" ]; then
  echo "factory-health: the factory is still at $commit, already recorded"
  exit 0
fi

echo "factory-health: the factory is at $commit, not yet recorded; recording it from storytree $(git -C "$RUNNER" rev-parse --short HEAD)"
status=0
node "$RUNNER/factory/plugins/micks-dev-loop/src/heavy-lock.mjs" -- timeout --kill-after=1m "$LIMIT" "${PNPM[@]}" -s check:factory-health "$FACTORY" --unrecorded || status=$?
if [ "$status" = 124 ] || [ "$status" = 137 ]; then
  echo "factory-health: the recording passed its limit of $LIMIT and was ended; the lock is free and the next tick tries again"
  exit 1
fi
[ "$status" = 0 ] || exit "$status"
mkdir -p "$(dirname "$LAST")"
echo "$commit" > "$LAST"
echo "factory-health: $commit is recorded"
