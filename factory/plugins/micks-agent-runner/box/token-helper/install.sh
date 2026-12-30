#!/usr/bin/env bash
set -eu

name=storytree-github-token
copy=/opt/$name
kept=/var/lib/$name
socket=/run/$name/token.sock
unit=/etc/systemd/system/$name.service
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
src="$(cd "$here/../../src" && pwd -P)"

refuse() {
  echo "install.sh: $1" >&2
  exit 1
}

agents=""
app_files=""
node=""
apply=""
undo=""
while [ $# -gt 0 ]; do
  case "$1" in
    --agents) agents="$2"; shift 2 ;;
    --app-files) app_files="$2"; shift 2 ;;
    --node) node="$2"; shift 2 ;;
    --apply) apply=1; shift ;;
    --undo) undo=1; shift ;;
    *) refuse "usage: install.sh --agents <user> --app-files <folder> [--node <node>] [--apply] | --undo --agents <user> [--apply]" ;;
  esac
done

[ -n "$agents" ] || refuse "name the agents' user with --agents <user>"
entry="$(getent passwd "$agents")" || refuse "no user $agents"
IFS=: read -r agents _ _ _ _ home _ <<< "$entry"
app_folder="$home/.storytree/github-app"

run() {
  if [ -n "$apply" ]; then
    "$@"
    return
  fi
  local line
  printf -v line '%q ' "$@"
  printf '%s\n' "${line% }"
}

if [ -n "$undo" ]; then
  run runuser -u "$agents" -- rm -f "$app_folder/helper.sock"
  run systemctl disable --now "$name.service"
  run rm -f "$unit"
  run systemctl daemon-reload
  run rm -rf "$copy"
  exit 0
fi

[ -n "$app_files" ] || refuse "name the folder holding the App's files with --app-files <folder>"
for file in automation.json automation.pem; do
  [ -f "$app_files/$file" ] || refuse "no $file in $app_files"
done
[ -n "$node" ] || node="$(command -v node)" || refuse "no node on PATH: name one with --node <node>"
[ -f "$node" ] && [ -x "$node" ] || refuse "no node at $node"
node="$(readlink -f "$node")"

if ! getent passwd "$name" > /dev/null; then
  run useradd --system --user-group --no-create-home --home-dir "$kept" --shell /usr/sbin/nologin "$name"
fi
run usermod -aG "$name" "$agents"
run install -d -o root -g root -m 0755 "$copy"
run install -o root -g root -m 0755 "$node" "$copy/node"
run install -o root -g root -m 0644 -t "$copy" "$src/app-token.mjs" "$src/token-helper.mjs"
run install -d -o "$name" -g "$name" -m 0700 "$kept"
run install -o "$name" -g "$name" -m 0600 -t "$kept" "$app_files/automation.json" "$app_files/automation.pem"
run install -o root -g root -m 0644 "$here/$name.service" "$unit"
run systemctl daemon-reload
run systemctl enable "$name.service"
run systemctl restart "$name.service"
run runuser -u "$agents" -- mkdir -p -m 0700 "$app_folder"
run runuser -u "$agents" -- ln -sfn "$socket" "$app_folder/helper.sock"
