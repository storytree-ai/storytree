#!/usr/bin/env bash
# git's ssh on the Mint box (core.sshCommand, set by setup-git-ssh.sh beside it; storytree increment_7cbf16c7fd61).
# GitHub refuses the box's deploy keys on some tries and lets the same key in on the next, the key it refuses offered
# and turned down outright (2026-11-04: the website key, which almost no lane uses, refused on 8 tries in 10, with two
# lanes running and no other ssh open, so the refusals do not follow how many lanes share a key). So a publickey refusal
# for a deploy-key alias (Host github.com-* in ~/.ssh/config) is tried again, SSH_RETRY_TRIES times in all (10) with
# SSH_RETRY_PAUSE seconds between (15). That is safe: git's remote side speaks first, so git has written nothing to
# ssh's stdin while authentication fails, and the try that gets in has all of it. Any other host or failure, and the
# last refusal, end at once with ssh's exit code.
set -u
ssh="${SSH_RETRY_SSH:-ssh}"; tries="${SSH_RETRY_TRIES:-10}"; pause="${SSH_RETRY_PAUSE:-15}"
alias=""
for arg in "$@"; do case "$arg" in github.com-*|*@github.com-*) alias="${arg#*@}";; esac; done
[ -n "$alias" ] || exec "$ssh" "$@"
err="$(mktemp)"; trap 'rm -f "$err"' EXIT
for ((try = 1; ; try++)); do
  { "$ssh" "$@" 2>&1 1>&3 3>&- | tee "$err" >&2; } 3>&1
  code="${PIPESTATUS[0]}"
  [ "$code" -eq 255 ] && [ "$try" -lt "$tries" ] && grep -q "Permission denied (publickey" "$err" || exit "$code"
  echo "ssh-retry: GitHub refused $alias's deploy key, which is transient; try $((try + 1)) of $tries in ${pause}s" >&2
  sleep "$pause"
done
