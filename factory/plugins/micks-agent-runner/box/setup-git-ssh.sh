#!/usr/bin/env bash
# The box's setup for git's ssh (storytree increment_7cbf16c7fd61): makes ssh-retry.sh beside it git's ssh for this user
# (git config --global core.sshCommand), so every push and fetch over a deploy-key alias retries GitHub's transient
# publickey refusal. Run it from storytree's shared checkout, which follows main, so the wrapper's updates reach git
# without running it again; running it again changes nothing.
set -eu
git config --global --replace-all core.sshCommand "$(cd "$(dirname "$0")" && pwd)/ssh-retry.sh"
