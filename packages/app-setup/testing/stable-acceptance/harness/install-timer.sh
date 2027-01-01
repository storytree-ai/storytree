#!/usr/bin/env bash
# Installs the stable routine on the Mint box: a checkout of its own kept at main (runner), and a systemd user timer
# that starts fortnight.sh every Monday at 09:00 local time; fortnight.sh acts only every 14 days. Like the box's lag
# timer (src/lag-box.mjs in Mick's factory plugin micks-dev-loop), it needs Linger=yes. Usage: install-timer.sh [--dry-run]
set -euo pipefail
REPO=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
LANES=$(node "$REPO/factory/plugins/micks-agent-runner/src/lanes-folder.mjs")
RUNNER=$LANES/stable-acceptance/runner
UNITS=$HOME/.config/systemd/user
PNPM=$(command -v pnpm); NODE_DIR=$(dirname "$(command -v node)")
GH=$(command -v gh || true); GH_DIR=${GH:+$(dirname "$GH"):}
MAIN=$(dirname "$(git -C "$REPO" rev-parse --path-format=absolute --git-common-dir)")
MAKE_RUNNER="git -C $MAIN worktree add -q -f -f --detach --lock $RUNNER"
[[ $(loginctl show-user "$USER" -p Linger) == Linger=yes ]] || { echo "Linger is off: the owner runs sudo loginctl enable-linger $USER"; exit 1; }
service="[Unit]
Description=Storytree: the fortnightly stable acceptance run on the old laptop (ADR-1032 D6)

[Service]
Type=oneshot
WorkingDirectory=-$RUNNER
Environment=PATH=$GH_DIR$NODE_DIR:$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin
ExecStartPre=/bin/sh -c 'test -e $RUNNER/.git || /usr/bin/$MAKE_RUNNER'
ExecStartPre=/usr/bin/git -C $RUNNER fetch -q origin main
ExecStartPre=/usr/bin/git -C $RUNNER checkout -q --detach FETCH_HEAD
ExecStartPre=/bin/sh -c 'cd $RUNNER && exec $PNPM install --frozen-lockfile'
ExecStart=/bin/bash $RUNNER/packages/app-setup/testing/stable-acceptance/harness/fortnight.sh
TimeoutStartSec=6h
StandardOutput=append:$LANES/stable-acceptance/timer.log
StandardError=append:$LANES/stable-acceptance/timer.log
"
timer="[Unit]
Description=Storytree: look every Monday whether the stable acceptance run is due

[Timer]
OnCalendar=Mon *-*-* 09:00:00
Persistent=true

[Install]
WantedBy=timers.target
"
if [[ ${1:-} == --dry-run ]]; then printf '%s\n---\n%s' "$service" "$timer"; exit 0; fi
mkdir -p "$UNITS" "$(dirname "$RUNNER")"
if [[ -e $RUNNER/.git && $(git -C "$RUNNER" rev-parse --path-format=absolute --git-common-dir 2>/dev/null) != "$MAIN/.git" ]]; then rm -rf "$RUNNER"; fi
[[ -e $RUNNER/.git ]] || $MAKE_RUNNER
printf '%s' "$service" > "$UNITS/stable-acceptance.service"
printf '%s' "$timer" > "$UNITS/stable-acceptance.timer"
systemctl --user daemon-reload
systemctl --user enable --now stable-acceptance.timer
systemctl --user list-timers stable-acceptance.timer --no-pager
