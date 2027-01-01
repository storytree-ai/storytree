#!/usr/bin/env bash
# The stable acceptance run (increment_82ef0ee2a9c9, ADR-1032 D6): on the old laptop, a fresh Windows user installs
# one exact build with the stable one-liner, opens the app, connects Claude Code, and a model-driven user (a headless
# Claude Code session given a user's goal) builds a small project through storytree and leaves feedback through the
# app's Send feedback page. A separate judge (judge.sh, a different model call) gives the verdict; cleanup removes the
# user and everything it made. Driven from the Mint box over ssh, as process_81a7122f6849 says.
# Before that, a second fresh user (the upgrade phases) installs the previous stable, seeds a library and two settings,
# and upgrades to the build as the app's updater does; what carried over decides the run's one UPGRADE: line (1.23).
#
# Usage: run.sh <0.3.N> [evidence folder] [phase...]
#   phases, in order: before upgrade-user upgrade-prepare upgrade-install upgrade-seed upgrade upgrade-check
#   upgrade-after user prepare signin install app setup turn1 shots1 turn2 feedback verify after judge
#   (default all; naming some reruns only those, for a run's repair). Evidence stays out of the repository's
#   history: by default stable-acceptance/<UTC stamp>-<version>/ in the pool's lanes folder.
#   The previous stable is STABLE_ACCEPTANCE_PREVIOUS (0.3.N), kept in the folder for a repair.
# Exit 0 only when the judge says PASS and the run's last UPGRADE: line says PASS; 4 when the run's user is not signed
# in, which judges nothing (PRECONDITION:).
set -uo pipefail
VERSION=${1:?usage: run.sh <0.3.N> [evidence folder] [phase...]}
[[ $VERSION =~ ^0\.3\.[1-9][0-9]*$ ]] || { echo "not a 0.3.<n> version: $VERSION" >&2; exit 2; }
HERE=$(cd "$(dirname "$0")" && pwd)
if [[ -z ${2:-} || -z ${STABLE_ACCEPTANCE_HOST:-} || -z ${STABLE_ACCEPTANCE_TOKEN_FILE:-} ]]; then
  LANES=$(node "$HERE/../../../../../factory/plugins/micks-agent-runner/src/lanes-folder.mjs") || exit 2
fi
OUT=${2:-$LANES/stable-acceptance/$(date -u +%Y%m%dT%H%M%SZ)-$VERSION}
shift $(( $# >= 2 ? 2 : 1 ))
PHASES=${*:-before upgrade-user upgrade-prepare upgrade-install upgrade-seed upgrade upgrade-check upgrade-after user prepare signin install app setup turn1 shots1 turn2 feedback verify after judge}
# The laptop's ssh name, kept on this box beside the runs rather than in the repository.
HOST=${STABLE_ACCEPTANCE_HOST:-$(cat "$LANES/stable-acceptance/host")}
[[ -n $HOST ]] || { echo "no laptop to run on: set STABLE_ACCEPTANCE_HOST or write its ssh name to $LANES/stable-acceptance/host" >&2; exit 2; }
PORT=9333
# The user's Claude Code signs in with a long-lived token made once for these runs (`claude setup-token`), kept on
# this box and put in the run's folder only for its life. Never a copy of anyone's sign-in: on 2026-10-16 a copied
# sign-in refreshed in a trial user rotated the token it came from, and the laptop's own Claude Code was signed out.
TOKEN=${STABLE_ACCEPTANCE_TOKEN_FILE:-$LANES/secrets/stable-acceptance.claude-token}
mkdir -p "$OUT/steps" "$OUT/ev" "$OUT/upgrade"
# A name of its own each run: a removed user's profile folder stays until the laptop restarts (user.ps1).
[[ -s $OUT/user ]] || echo "st-${VERSION#0.3.}-$(date -u +%m%d%H%M)" > "$OUT/user"
MAIN=$(cat "$OUT/user")
[[ -s $OUT/upgrade-user ]] || echo "st-u${VERSION#0.3.}-$(date -u +%m%d%H%M)" > "$OUT/upgrade-user"
UPGRADER=$(cat "$OUT/upgrade-user")
# The build the upgrade starts from (the pinned stable), kept for a repair.
PREVIOUS=${STABLE_ACCEPTANCE_PREVIOUS:-$(cat "$OUT/previous" 2>/dev/null)}
if [[ $PREVIOUS =~ ^0\.3\.[1-9][0-9]*$ ]]; then echo "$PREVIOUS" > "$OUT/previous"; else PREVIOUS=; fi
UPGRADED=
# The upgrade check's one line, unstamped as the judge's VERDICT line is, so the routine finds it at the start of a line.
upgrade_line() { echo "$*" | tee -a "$OUT/run.log"; UPGRADED=1; }
# The reason inside the parentheses of a step's "<what>: no (<reason>)" line.
reason() { sed -nE -e "s/^$1: no *\((.*)\) *\$/\1/p" -e t -e "s/^$1: no *(.+)\$/\1/p" <<<"$2" | head -1; }
log() { echo "[$(date '+%F %T')] $*" | tee -a "$OUT/run.log"; }
admin() { ssh -n "$HOST" "powershell -NoProfile -ExecutionPolicy Bypass -File st-acc\\$*" 2>&1 | tr -d '\r'; }
put() { scp -q "$1" "$HOST:$RUN/$2"; }
# A step runs as the fresh user through its task; its output goes to the run's log.
step() {
  local name=$1 minutes=$2 more=${3:-}
  sed -e "s|@VERSION@|${STEP_VERSION:-$VERSION}|g" -e "s|@INSTALLER@|$INSTALLER|g" -e "s|@PORT@|$PORT|g" -e "s|@N@|${N:-}|g" -e "s|@MORE@|$more|g" "$HERE/steps/$name.ps1" > "$OUT/steps/$name.ps1"
  scp -q "$OUT/steps/$name.ps1" "$HOST:st-acc/$name.ps1"
  admin "user.ps1 step $NAME %USERPROFILE%\\st-acc\\$name.ps1 $minutes" | tee -a "$OUT/run.log"
}
# What comes back is scrubbed at once (UTF-8; no home folders, machine names, session ids or connectors), as the
# repository's evidence check wants it, so a capture copied into the repository later carries none of them either.
REPO=$(git -C "$HERE" rev-parse --show-toplevel)
fetch() { scp -q -r "$HOST:$RUN/ev/*" "$EV/" 2>/dev/null; (cd "$REPO" && pnpm -s scrub:evidence "$EV") >> "$OUT/run.log" 2>&1; }
# The user, its task, profile and run folder removed, and the laptop compared with before the run.
cleanup() {
  fetch
  admin "user.ps1 remove $NAME" | tee -a "$OUT/run.log"
  admin state.ps1 > "$OUT/state-after.txt"
  ssh -n "$HOST" "rmdir /s /q st-acc" >/dev/null 2>&1
  diff <(grep -v '^st-profiles:' "$OUT/state-before.txt") <(grep -v '^st-profiles:' "$OUT/state-after.txt") > "$OUT/state-diff.txt" \
    && log "the laptop is as it was before the run" || log "the laptop differs from before the run: state-diff.txt"
}
# One line of the user's last reply, "<FIELD>: <value>", as the prompt asks for it; the reply may set it in markdown
# (on 2026-11-02 it said **TEST COMMAND:** `npm test`, which a bare ^TEST COMMAND: missed, and the run typed nothing).
said() {
  node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).reply)' "$OUT/turn-2.summary.json" \
    | sed -nE "s/^[-*_> ]*$1:[*_]*[[:space:]]*//p" | head -1 | sed -E 's/[[:space:]]*[*_]+$//; s/^`(.*)`$/\1/'
}
cdp() { printf '%s\n' "$@" > "$OUT/steps/cdp-steps.txt"; put "$OUT/steps/cdp-steps.txt" cdp-steps.txt; step cdp 5; fetch; }
# The installer: the newest release's one-liner when it takes a version; until a release carries that option
# (increment_eddead0e5ef2), main's copy of the same file, which each release publishes unchanged.
INSTALLER=https://github.com/storytree-ai/storytree/releases/latest/download/install-storytree.ps1
curl -fsSL "$INSTALLER" | grep -q STORYTREE_ACCEPTANCE_VERSION \
  || INSTALLER=https://raw.githubusercontent.com/storytree-ai/storytree/main/packages/app-setup/src/deliver/install.ps1

ssh -n "$HOST" "if not exist st-acc mkdir st-acc" >/dev/null
for f in user.ps1 state.ps1; do scp -q "$HERE/$f" "$HOST:st-acc/$f"; done
for phase in $PHASES; do
  log "phase $phase"
  # The upgrade phases act as the upgrade user and keep their evidence in upgrade/, so the main run's are not overwritten.
  case $phase in
    upgrade*) NAME=$UPGRADER; EV=$OUT/upgrade ;;
    *) NAME=$MAIN; EV=$OUT/ev ;;
  esac
  RUN="C:/ProgramData/st-acceptance/$NAME"
  # One UPGRADE: line a run: once the check has its answer, the rest of it is not run (but its user is still removed).
  if [[ $phase == upgrade* && $phase != upgrade-after && -n $UPGRADED ]]; then log "phase $phase skipped: the upgrade check has its answer"; continue; fi
  case $phase in
    before)
      [[ -s $TOKEN ]] || { log "no Claude Code token at $TOKEN: the owner makes one with claude setup-token (README)"; exit 3; }
      echo "$VERSION" > "$OUT/version"; echo "$INSTALLER" > "$OUT/installer"
      # A stopped run's leftover user is swept first, so the laptop as found is noted without it and its removal is
      # not read as this run's change (on 2026-11-04 a run after a stopped one failed criterion 7 so).
      admin "user.ps1 sweep" | tee -a "$OUT/run.log"
      admin state.ps1 > "$OUT/state-before.txt" ;;
    upgrade-user)
      if [[ -z $PREVIOUS ]]; then upgrade_line "UPGRADE: HARNESS: no previous stable is named, so nothing was upgraded (set STABLE_ACCEPTANCE_PREVIOUS to 0.3.<n>)"
      else admin "user.ps1 create $NAME" | tee -a "$OUT/run.log"; fi ;;
    upgrade-prepare) step prepare 10 ;;
    upgrade-install) STEP_VERSION=$PREVIOUS step install 20; fetch ;;
    upgrade-seed)
      # The previous stable's user connects Claude Code with the app's Connect button, then seeds a library and two
      # settings by the command line, as a user of that build would.
      put "$HERE/steps/cdp.mjs" cdp.mjs
      step app 5
      cdp "mouse:Connect Claude Code" wait:10000 "text:[data-connect]" shot:u1-connected
      said=$(step upgrade-seed 10); fetch
      grep -q '^seeded: yes' <<<"$said" \
        || upgrade_line "UPGRADE: HARNESS: the previous stable $PREVIOUS did not install or seed: $(reason seeded "$said" | grep . || echo 'the seed step said nothing')" ;;
    upgrade)
      said=$(step upgrade 20); fetch
      grep -q '^upgraded: yes' <<<"$said" \
        || upgrade_line "UPGRADE: FAIL: $(reason upgraded "$said" | grep . || echo 'the upgrade step said nothing')" ;;
    upgrade-check)
      said=$(step upgrade-check 10); fetch
      if grep -q '^carried over: yes' <<<"$said"; then
        upgrade_line "UPGRADE: PASS ($PREVIOUS upgraded to $VERSION: library, settings and agent connection carried over)"
      else upgrade_line "UPGRADE: FAIL: $(reason 'carried over' "$said" | grep . || echo 'the check step said nothing')"; fi ;;
    upgrade-after) fetch; admin "user.ps1 remove $NAME" | tee -a "$OUT/run.log" ;;
    user) admin "user.ps1 create $NAME" | tee -a "$OUT/run.log" ;;
    prepare)
      step prepare 10
      # All whitespace goes: a token pasted from a wrapped terminal line arrives with spaces in it, and Claude Code
      # then reads it as no sign-in at all.
      tr -d '[:space:]' < "$TOKEN" > "$OUT/steps/claude-token.txt"; put "$OUT/steps/claude-token.txt" claude-token.txt
      rm -f "$OUT/steps/claude-token.txt" ;;
    signin)
      # A user its Claude Code does not answer measures the sign-in, not the build: the run stops before installing it,
      # and the routine files that as the run's precondition, never as the build's regression (friction_58e4eda75992).
      said=$(step signin 5)
      if ! grep -q '^signed in: yes' <<<"$said"; then
        # Unstamped, as the judge's VERDICT line is, so the routine finds it at the start of a line.
        why=$(sed -n 's/^signed in: no *//p' <<<"$said" | head -1)
        echo "PRECONDITION: the run user's Claude Code is not signed in: ${why:-the sign-in step said nothing}" | tee -a "$OUT/run.log"
        cleanup; exit 4
      fi ;;
    install) step install 20; fetch ;;
    app)
      put "$HERE/steps/cdp.mjs" cdp.mjs
      step app 5
      cdp wait:15000 shot:01-first-open buttons: "text:#setup-help-title" ;;
    setup)
      # The installer leaves connecting the agent and adding a project to the app ("In the app, connect your coding
      # agents and, when you want one, add a project"), so the user takes both before turn 1, as a first user would:
      # Connect Claude Code on the first-open guide, then ~\tipjar added as the guide offers it (project.ps1).
      cdp "mouse:Connect Claude Code" wait:10000 "text:[data-connect]" shot:01b-connected
      step project 5
      cdp wait:5000 buttons: shot:01c-project-added ;;
    turn1)
      put "$HERE/prompts/turn-1.txt" prompt-1.txt
      N=1 step turn 75; fetch
      node "$HERE/sum.mjs" "$OUT/ev/turn-1.jsonl" > "$OUT/turn-1.summary.json" ;;
    shots1) cdp "mouse:Close app menu" wait:2000 shot:02-after-build "mouse:Stories" wait:2000 shot:03-stories ;;
    turn2)
      put "$HERE/prompts/turn-2.txt" prompt-2.txt
      N=2 step turn 20 --continue; fetch
      node "$HERE/sum.mjs" "$OUT/ev/turn-2.jsonl" > "$OUT/turn-2.summary.json" ;;
    feedback)
      said 'FEEDBACK TITLE' > "$OUT/steps/feedback-title.txt"
      said FEEDBACK > "$OUT/steps/feedback-body.txt"
      put "$OUT/steps/feedback-title.txt" feedback-title.txt; put "$OUT/steps/feedback-body.txt" feedback-body.txt
      cdp "mouse:App menu" wait:1500 "mouse:Help" wait:1500 "mouse:Send feedback" wait:1500 shot:04-feedback-page \
        "mouse:css=[data-feedback-form] input[name=title]" "typefile:$RUN/feedback-title.txt" \
        "mouse:css=[data-feedback-form] textarea" "typefile:$RUN/feedback-body.txt" shot:05-feedback-written \
        "mouse:Open GitHub draft" wait:3000 "text:[data-feedback-status]" shot:06-feedback-opened ;;
    verify)
      said 'TEST COMMAND' > "$OUT/steps/test-command.txt"
      put "$OUT/steps/test-command.txt" test-command.txt
      # The folder the user's turns wrote the project into (sum.mjs), which verify.ps1 looks in.
      node -e 'try { console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).project ?? "") } catch { console.log("") }' "$OUT/turn-1.summary.json" > "$OUT/steps/project.txt"
      put "$OUT/steps/project.txt" project.txt
      step verify 15; fetch ;;
    after) cleanup ;;
    judge) bash "$HERE/judge.sh" "$OUT"; status=$? ;;
    *) log "unknown phase $phase"; exit 2 ;;
  esac
done
# A run whose upgrade did not carry over (or could not be checked) does not pass, whatever the judge said.
status=${status:-0}
last=$(grep '^UPGRADE:' "$OUT/run.log" | tail -1)
[[ -z $last || $last == "UPGRADE: PASS"* ]] || (( status != 0 )) || status=1
exit "$status"
