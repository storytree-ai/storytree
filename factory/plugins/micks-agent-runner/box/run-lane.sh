#!/usr/bin/env bash
# Versioned in micks-agent-runner (ADR-1216 D4), from the copy the box ran from ~/storytree-lanes on 2026-11-03; it runs this
# plugin's own runner, so the box uses it only once the module switch names micks-agent-runner (ADR-1216 D5(e)).
# Mint lanes run Codex gpt-6-astra until Codex's weekly allowance reaches 95%, then Claude Code claude-opus-5-6 until
# it resets (owner, 2026-10-06; ADR-0929). Since 2026-10-08 this file is a thin shim over the repo's lane runner,
# micks-agent-runner's src/runner.mjs in ~/code/storytree03/factory/plugins (arc_08e1c7377c9a): it picks the engine, runs the lane
# in the foreground, hands a Codex lane that stops on its limit to Claude once, and prints its decisions.
# Usage: run-lane.sh [--manager] <brief-file> <log> <err> [add-dir ...]      (run it from the folder the lane works in)
#        run-lane.sh status                                      (the reading and the next lane's engine)
set -u
command -v node >/dev/null 2>&1 || PATH="$(ls -d "$HOME"/.nvm/versions/node/*/bin | sort -V | tail -n1):$PATH"
PATH="$HOME/code/storytree03/factory/plugins/micks-agent-runner/box/gh:$PATH"
P="$HOME/code/storytree03/factory/plugins/micks-agent-runner"
R="$P/src/runner.mjs"
T="$(cd "$P" && node --input-type=module -e 'process.stdout.write(import.meta.resolve("tsx"))')" || exit 1
[ "${1:-}" = status ] && exec env -u STORYTREE_LANE_RUN node --import "$T" "$R" status
[ $# -ge 3 ] || { echo "usage: run-lane.sh [--manager] <brief-file> <log> <err> [add-dir ...] | status" >&2; exit 2; }
exec env -u STORYTREE_LANE_RUN node --import "$T" "$R" run "$@"
