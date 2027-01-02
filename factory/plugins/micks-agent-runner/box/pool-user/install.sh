#!/usr/bin/env bash
set -eu

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
plugin="$(cd "$here/../.." && pwd -P)"
checkout="$(cd "$plugin/../../.." && pwd -P)"
apply=""
undo=""
owner="${SUDO_USER:-}"
pool_user=storytree-agents
node_dir=""
claude=""
app_files=""
apply_seen=0
undo_seen=0
upload_seen=0
upload_keys=""
upload_filter=""
authorized_repos=""

refuse() {
  printf 'install.sh: %s\n' "$1" >&2
  exit 1
}

while [ $# -gt 0 ]; do
  case "$1" in
    --apply)
      [ "$apply_seen" -eq 0 ] || refuse "--apply may be given only once"
      apply_seen=1
      apply=1
      shift
      ;;
    --undo)
      [ "$undo_seen" -eq 0 ] || refuse "--undo may be given only once"
      undo_seen=1
      undo=1
      shift
      ;;
    --upload-deploy-keys)
      [ "$upload_seen" -eq 0 ] || refuse "--upload-deploy-keys may be given only once"
      upload_seen=1
      upload_keys=1
      shift
      ;;
    --owner|--pool-user|--node-dir|--claude|--app-files)
      [ $# -ge 2 ] || refuse "$1 needs a value"
      case "$2" in --*) refuse "$1 needs a value" ;; esac
      case "$1" in
        --owner) owner="$2" ;;
        --pool-user) pool_user="$2" ;;
        --node-dir) node_dir="$2" ;;
        --claude) claude="$2" ;;
        --app-files) app_files="$2" ;;
      esac
      shift 2
      ;;
    *) refuse "unknown argument $1" ;;
  esac
done

[ -z "$upload_keys" ] || [ -z "$undo" ] || refuse "--upload-deploy-keys cannot be combined with --undo"
[ "$(id -u)" = 0 ] || refuse "run as root"
[ -n "${SUDO_USER:-}" ] && [ "$SUDO_USER" != root ] || refuse "a non-root SUDO_USER is required"
[ -n "$owner" ] && [ "$owner" != root ] || refuse "a non-root owner is required"
case "$owner" in *[!A-Za-z0-9._-]*) refuse "invalid owner name" ;; esac
case "$pool_user" in ''|*[!A-Za-z0-9._-]*) refuse "invalid pool user name" ;; esac
owner_entry="$(getent passwd "$owner")" || refuse "no owner $owner"
owner_home="$(printf '%s\n' "$owner_entry" | cut -d: -f6)"
[ -n "$owner_home" ] && [ -d "$owner_home" ] || refuse "the owner's home is unavailable"

if [ -z "$node_dir" ]; then
  node_path="$(command -v node)" || refuse "no Node 24 found; use --node-dir"
  node_dir="$(dirname "$node_path")"
fi
[ -f "$node_dir/node" ] && [ -x "$node_dir/node" ] || refuse "no executable Node at $node_dir/node"
node_version="$("$node_dir/node" --version)" || refuse "Node does not run"
case "$node_version" in v24.*) ;; *) refuse "Node 24 is required" ;; esac
node_parent="$(dirname "$node_dir")"
[ -f "$node_dir/pnpm" ] || refuse "no pnpm launcher at $node_dir/pnpm"
if [ -z "$claude" ]; then
  claude="$(command -v claude)" || refuse "no Claude executable found; use --claude"
fi
[ -f "$claude" ] && [ -x "$claude" ] || refuse "no executable Claude at $claude"
if [ -z "$app_files" ]; then
  app_files="$owner_home/.storytree/github-app"
fi
[ -d "$app_files" ] || refuse "no App folder $app_files"
[ -f "$app_files/automation.json" ] && [ -f "$app_files/automation.pem" ] || refuse "the App folder needs automation.json and automation.pem"

for command in sh cat cut dirname getent id openssl sha256sum useradd usermod loginctl systemctl runuser install mkdir chmod chown chgrp ln cp mv rm ssh-keygen git pnpm psql; do
  command -v "$command" >/dev/null 2>&1 || refuse "missing system command $command"
done
if [ -n "$upload_keys" ]; then
  command -v gh >/dev/null 2>&1 || refuse "missing system command gh"
fi
for path in "$plugin/box/token-helper/install.sh" "$plugin/box/agent-pool.json" "$plugin/box/run-lane.sh" "$plugin/box/ssh-retry.sh" "$checkout/packages/repo-checks/box/factory-health.service" "$checkout/packages/repo-checks/box/factory-health.timer" "$checkout/factory/plugins/session-manager/box/session-manager.service" "$checkout/factory/plugins/session-manager/box/session-manager.timer" "$checkout/factory/plugins/experiments/box/bench-sweep.service" "$checkout/factory/plugins/experiments/box/bench-sweep.timer" "$here/library-backup-status.mjs" "$here/study-role.mjs" "$checkout/packages/file-replacement/package.json" "$checkout/packages/file-replacement/src/index.ts" "$checkout/packages/file-replacement/src/rename-into-place.ts" "$here/storytree-library-backup-status.service" "$here/storytree-library-backup-status.timer" "$here/storytree-agent"; do
  [ -f "$path" ] || refuse "missing repository file $path"
done

helper="${STORYTREE_POOL_USER_HELPER_INSTALLER:-$plugin/box/token-helper/install.sh}"
[ -x "$helper" ] || refuse "the fixed token-helper installer is not executable"
backup_source="${STORYTREE_LIBRARY_BACKUPS:-$owner_home/storytree-lanes/library-backups}"
receipts="${STORYTREE_LIBRARY_BACKUP_RECEIPTS:-/var/lib/storytree-library-backup-receipts}"
pool_defaults="$owner_home/.storytree/agent-pool.json"
[ -f "$pool_defaults" ] || pool_defaults="$plugin/box/agent-pool.json"
[ -d "$backup_source" ] || refuse "no backup source $backup_source"
runtime=/opt/storytree-agents
systemd_dir="${STORYTREE_POOL_USER_SYSTEMD_DIR:-/etc/systemd/system}"
helper_copy="${STORYTREE_POOL_USER_HELPER_COPY:-/opt/storytree-github-token}"
pool_home=""
pool_uid=""
linger=no
if pool_entry="$(getent passwd "$pool_user")"; then
  pool_home="$(printf '%s\n' "$pool_entry" | cut -d: -f6)"
  pool_uid="$(printf '%s\n' "$pool_entry" | cut -d: -f3)"
  if [ -z "$undo" ]; then
    if linger_line="$(loginctl show-user "$pool_user" -p Linger 2>&1)"; then
      case "$linger_line" in *Linger=yes*) linger=yes ;; esac
    else
      case "$linger_line" in
        *"not logged in or lingering"*) linger=no ;;
        *) printf '%s\n' "$linger_line" >&2; refuse "cannot read the pool user's linger state" ;;
      esac
    fi
  fi
fi

new_token=""
if [ ! -t 0 ]; then
  new_token="$(cat)"
fi

run() {
  if [ -n "$apply" ]; then
    "$@"
  else
    local line
    printf -v line '%q ' "$@"
    printf '%s\n' "${line% }"
  fi
}

run_as() {
  local script="$1"
  shift
  run runuser -u "$pool_user" -- sh -c "$script" sh "$@"
}

if [ -z "$undo" ]; then
  if command -v dockerd-rootless-setuptool.sh >/dev/null 2>&1 && ! command -v docker >/dev/null 2>&1; then
    refuse "docker is required when dockerd-rootless-setuptool.sh is installed"
  fi
  postgres_probe="SELECT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user), EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'storytree_library');"
  if [ -n "$apply" ]; then
    if ! postgres_prerequisites="$(runuser -u "$owner" -- psql -q -A -t -v ON_ERROR_STOP=1 -c "$postgres_probe")"; then
      refuse "cannot inspect PostgreSQL prerequisites"
    fi
    case "$postgres_prerequisites" in
      "t|t") ;;
      "f|t"|"f|f") refuse "the selected owner is not a PostgreSQL superuser" ;;
      "t|f") refuse "storytree_library is absent" ;;
      *) refuse "the PostgreSQL prerequisite result is not recognized" ;;
    esac
  else
    run runuser -u "$owner" -- psql -q -A -t -v ON_ERROR_STOP=1 -c "$postgres_probe"
  fi
fi

install_runtime() {
  run install -d -o root -g root -m 0755 "$runtime"
  run cp -a "$node_dir/." "$runtime/bin"
  for folder in lib include share; do
    if [ -d "$node_parent/$folder" ]; then
      run cp -a "$node_parent/$folder/." "$runtime/$folder"
    fi
  done
  run install -o root -g root -m 0755 "$node_dir/node" "$runtime/node"
  run ln -s -f -n bin/pnpm "$runtime/pnpm"
  run install -o root -g root -m 0755 "$claude" "$runtime/claude"
  run install -o root -g root -m 0644 "$here/library-backup-status.mjs" "$runtime/library-backup-status.mjs"
  run install -d -o root -g root -m 0755 "$runtime/node_modules/@storytree/file-replacement/src"
  run install -o root -g root -m 0644 "$checkout/packages/file-replacement/package.json" "$runtime/node_modules/@storytree/file-replacement/package.json"
  run install -o root -g root -m 0644 -t "$runtime/node_modules/@storytree/file-replacement/src" "$checkout/packages/file-replacement/src/index.ts" "$checkout/packages/file-replacement/src/rename-into-place.ts"
  run_as 'set -eu; umask 077; mkdir -p "$HOME/.nvm/versions/node/'"$node_version"'" "$HOME/.claude" "$HOME/.storytree" "$HOME/code" "$HOME/storytree-lanes" "$HOME/storytree-experiments"; ln -s -f -n "'"$runtime"'" "$HOME/.nvm/versions/node/'"$node_version"'/bin"; if [ ! -f "$HOME/.claude/settings.json" ]; then printf "%s\n" "{\"disableClaudeAiConnectors\":true}" > "$HOME/.claude/settings.json"; fi'
}

generate_deploy_keys() {
  run_as 'set -eu; retry=$1; shift; umask 077; mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"; for spec; do key=${spec%%|*}; rest=${spec#*|}; host=${rest%%|*}; repo=${rest#*|}; path="$HOME/.ssh/$key"; if [ ! -f "$path" ]; then ssh-keygen -q -t ed25519 -N "" -f "$path"; fi; chmod 600 "$path"; printf "Deploy key %s for %s\n" "$path.pub" "$repo"; done; if [ ! -f "$HOME/.ssh/config" ]; then for spec; do key=${spec%%|*}; rest=${spec#*|}; host=${rest%%|*}; printf "Host %s\n  HostName github.com\n  User git\n  IdentityFile %s/.ssh/%s\n  IdentitiesOnly yes\n" "$host" "$HOME" "$key" >> "$HOME/.ssh/config"; done; fi; chmod 600 "$HOME/.ssh/config"; cp "$retry" "$HOME/.ssh/ssh-retry.sh"; chmod 700 "$HOME/.ssh/ssh-retry.sh"; git config --global --replace-all core.sshCommand "$HOME/.ssh/ssh-retry.sh"' "$plugin/box/ssh-retry.sh" storytree_deploy\|github.com-storytree\|storytree-ai/storytree factory_deploy\|github.com-factory\|HuaMick/storytree-factory website_deploy\|github.com-website\|storytree-ai/storytree-website docflow_deploy\|github.com-docflow\|storytree-ai/docflow little_forest_deploy\|github.com-little-forest\|storytree-ai/little-forest storytree-bench-slopcode_deploy\|github.com-storytree-bench-slopcode\|storytree-ai/storytree-bench-slopcode storytree-bench-lhtb_deploy\|github.com-storytree-bench-lhtb\|storytree-ai/storytree-bench-lhtb
}

upload_deploy_keys() {
  [ -n "$upload_keys" ] || return 0
  upload_filter=1
  authorized_repos="|"
  local actual_pool_home spec repo key destination listed pub
  if [ -n "$apply" ]; then
    actual_pool_home="$(getent passwd "$pool_user" | cut -d: -f6)"
  else
    actual_pool_home="${pool_home:-/home/$pool_user}"
  fi
  for spec in storytree-ai/storytree\|storytree_deploy\|code/storytree03 storytree-ai/storytree-website\|website_deploy\|code/storytree-website storytree-ai/docflow\|docflow_deploy\|code/docflow storytree-ai/little-forest\|little_forest_deploy\|code/little-forest storytree-ai/storytree-bench-slopcode\|storytree-bench-slopcode_deploy\|code/storytree-bench-slopcode HuaMick/storytree-factory\|factory_deploy\|.storytree/your-factory; do
    repo=${spec%%|*}
    destination=${spec##*|}
    [ -d "$actual_pool_home/$destination/.git" ] && continue
    spec=${spec#*|}
    key=${spec%%|*}
    pub="$actual_pool_home/.ssh/$key.pub"
    if [ -z "$apply" ]; then
      run env GH_CONFIG_DIR="$owner_home/.config/gh" gh repo deploy-key list --repo "$repo" --json key
    fi
    if listed="$(GH_CONFIG_DIR="$owner_home/.config/gh" gh repo deploy-key list --repo "$repo" --json key)"; then
      if [ -f "$pub" ] && printf '%s' "$listed" | "$node_dir/node" -e 'const fs=require("node:fs"); let text=""; process.stdin.on("data",(chunk)=>text+=chunk); process.stdin.on("end",()=>{ const identity=fs.readFileSync(process.argv[1],"utf8").trim().split(/\s+/).slice(0,2).join(" "); const matches=JSON.parse(text).some(({key})=>typeof key==="string" && key.trim().split(/\s+/).slice(0,2).join(" ")===identity); process.exitCode=matches?0:1; });' "$pub"; then
        authorized_repos="${authorized_repos}${repo}|"
        continue
      fi
    fi
    if run env GH_CONFIG_DIR="$owner_home/.config/gh" gh repo deploy-key add "$pub" --repo "$repo"; then
      authorized_repos="${authorized_repos}${repo}|"
    fi
  done
}

clone_projects() {
  run_as 'set -eu; filter=$1; authorized=$2; shift 2; for spec; do name=${spec%%|*}; rest=${spec#*|}; project=${rest%%|*}; rest=${rest#*|}; host=${rest%%|*}; rest=${rest#*|}; repo=${rest%%|*}; key=${rest#*|}; if [ "$filter" = 1 ] && [ -n "$host" ]; then case "$authorized" in *"|$repo|"*) ;; *) continue ;; esac; fi; if [ "$name" = factory ]; then destination="$HOME/.storytree/your-factory"; else destination="$HOME/code/$name"; fi; if [ ! -d "$destination/.git" ]; then if [ -n "$host" ]; then url="git@$host:$repo.git"; else url="https://github.com/$repo.git"; fi; if ! git clone "$url" "$destination"; then if [ -n "$key" ]; then printf "Deploy key %s for %s\n" "$HOME/.ssh/$key.pub" "$repo"; fi; continue; fi; fi; mkdir -p "$destination/.storytree"; if [ ! -f "$destination/.storytree/project.json" ]; then printf "{\"project\":\"%s\"}\n" "$project" > "$destination/.storytree/project.json"; fi; if [ -f "$destination/pnpm-lock.yaml" ]; then fingerprint=$(sha256sum "$destination/pnpm-lock.yaml"); fingerprint=${fingerprint%% *}; marker="$destination/.storytree/pool-user-pnpm-install.sha256"; if [ ! -f "$marker" ] || [ "$(cat "$marker")" != "$fingerprint" ]; then (cd "$destination" && pnpm install --frozen-lockfile); printf "%s\n" "$fingerprint" > "$marker"; fi; fi; done; if [ -d "$HOME/.storytree/your-factory" ]; then ln -s -f -n "$HOME/code/storytree03" "$HOME/.storytree/your-factory/storytree"; fi' "$upload_filter" "$authorized_repos" storytree03\|storytree\|github.com-storytree\|storytree-ai/storytree\|storytree_deploy storytree-website\|storytree-website\|github.com-website\|storytree-ai/storytree-website\|website_deploy reward-access-website\|reward-access-website\|\|HuaMick/reward-access-website\| docflow\|docflow\|github.com-docflow\|storytree-ai/docflow\|docflow_deploy little-forest\|little-forest\|github.com-little-forest\|storytree-ai/little-forest\|little_forest_deploy storytree-bench-slopcode\|storytree-bench-slopcode\|github.com-storytree-bench-slopcode\|storytree-ai/storytree-bench-slopcode\|storytree-bench-slopcode_deploy factory\|voice\|github.com-factory\|HuaMick/storytree-factory\|factory_deploy
}

write_settings() {
  run_as 'set -eu; umask 077; mkdir -p "$HOME/.storytree/0.3"; if [ ! -f "$HOME/.storytree/agent-pool.json" ]; then cp "$1" "$HOME/.storytree/agent-pool.json"; fi; if [ ! -f "$HOME/.storytree/0.3/settings.json" ]; then printf "%s\n" "{\"library\":{\"location\":\"postgres\",\"address\":\"postgres://storytree_agents@127.0.0.1:5432/postgres\"},\"modules-off\":[\"agent-pool\",\"experiments\",\"micks-dev-loop\",\"voice\"],\"stand-ins\":{\"voice\":\"voice\",\"experiments\":\"experiments\",\"agent-pool\":\"micks-agent-runner\",\"micks-dev-loop\":\"micks-dev-loop\"}}" > "$HOME/.storytree/0.3/settings.json"; fi; chmod 600 "$HOME/.storytree/agent-pool.json" "$HOME/.storytree/0.3/settings.json"; printf "pool lanes configuration: %s\n" "$HOME/.storytree/agent-pool.json"' "$pool_defaults"
}

install_user_units() {
  run_as 'set -eu; mkdir -p "$HOME/.config/systemd/user/factory-health.service.d" "$HOME/storytree-lanes"; cp "$1" "$HOME/.config/systemd/user/factory-health.service"; cp "$2" "$HOME/.config/systemd/user/factory-health.timer"; cp "$3" "$HOME/.config/systemd/user/session-manager.service"; cp "$4" "$HOME/.config/systemd/user/session-manager.timer"; cp "$5" "$HOME/.config/systemd/user/bench-sweep.service"; cp "$6" "$HOME/.config/systemd/user/bench-sweep.timer"; cp "$7" "$HOME/storytree-lanes/run-lane.sh"; chmod 700 "$HOME/storytree-lanes/run-lane.sh"; printf "[Service]\nEnvironment=STORYTREE_LIBRARY_BACKUPS=%s\n" "$8" > "$HOME/.config/systemd/user/factory-health.service.d/library-backup-receipts.conf"' "$checkout/packages/repo-checks/box/factory-health.service" "$checkout/packages/repo-checks/box/factory-health.timer" "$checkout/factory/plugins/session-manager/box/session-manager.service" "$checkout/factory/plugins/session-manager/box/session-manager.timer" "$checkout/factory/plugins/experiments/box/bench-sweep.service" "$checkout/factory/plugins/experiments/box/bench-sweep.timer" "$plugin/box/run-lane.sh" "$receipts"
}

new_library_role() {
  local generate_script='set -eu; umask 077; mkdir -p "$HOME/.storytree/library-host"; if [ ! -f "$HOME/.storytree/library-host/postgres-password" ] && [ ! -f "$HOME/.storytree/library-host/postgres-password.new" ]; then openssl rand -hex 32 > "$HOME/.storytree/library-host/postgres-password.new"; fi'
  local study_script='set -eu; if [ -f "$HOME/.storytree/library-host/postgres-password.new" ]; then mv "$HOME/.storytree/library-host/postgres-password.new" "$HOME/.storytree/library-host/postgres-password"; fi; sign_in=$(cat "$HOME/.storytree/library-host/postgres-password"); update_pgpass() { temporary="$1.new"; pool_written=0; : > "$temporary"; if [ -f "$1" ]; then while IFS= read -r line || [ -n "$line" ]; do case "$line" in 127.0.0.1:5432:\*:storytree_agents:*) if [ "$pool_written" -eq 0 ]; then printf "127.0.0.1:5432:*:storytree_agents:%s\n" "$2"; pool_written=1; fi ;; *) printf "%s\n" "$line" ;; esac; done < "$1" > "$temporary"; fi; if [ "$pool_written" -eq 0 ]; then printf "127.0.0.1:5432:*:storytree_agents:%s\n" "$2" >> "$temporary"; fi; chmod 600 "$temporary"; mv "$temporary" "$1"; }; update_pgpass "$HOME/.pgpass" "$sign_in"; update_pgpass "$HOME/.storytree/library-host/pgpass" "$sign_in"; chmod 600 "$HOME/.storytree/library-host/postgres-password" "$HOME/.storytree/library-host/pgpass" "$HOME/.pgpass"; unset sign_in; if [ -d "$HOME/code/storytree03/.git" ]; then cd "$HOME/code/storytree03"; PATH="'"$runtime"':$PATH" node --import tsx "$HOME/code/storytree03/factory/plugins/micks-agent-runner/box/pool-user/study-role.mjs"; fi'
  run_as "$generate_script"
  if [ -n "$apply" ]; then
    local actual_pool_home password_file password
    actual_pool_home="$(getent passwd "$pool_user" | cut -d: -f6)"
    password_file="$actual_pool_home/.storytree/library-host/postgres-password"
    [ -f "$password_file" ] || password_file="$actual_pool_home/.storytree/library-host/postgres-password.new"
    password="$(cat "$password_file")"
    if ! printf '%s\n' \
      "BEGIN;" \
      "SET SESSION log_min_error_statement = panic;" \
      "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'storytree_agents') AS role_exists \gset" \
      '\if :role_exists' \
      '\else' \
      "CREATE ROLE storytree_agents LOGIN PASSWORD '$password';" \
      '\endif' \
      "GRANT storytree_library TO storytree_agents;" \
      "ALTER ROLE storytree_agents SET ROLE storytree_library;" \
      "COMMIT;" | run runuser -u "$owner" -- psql -q -v ON_ERROR_STOP=1; then
      unset password
      return 1
    fi
    unset password
  else
    run runuser -u "$owner" -- psql -q -v ON_ERROR_STOP=1
  fi
  run_as "$study_script"
}

store_claude_token() {
  [ -n "$new_token" ] || return 0
  local script='set -eu; IFS= read -r token || true; [ -n "$token" ] || exit 0; export STORYTREE_NEW_CLAUDE_TOKEN="$token"; PATH="'"$runtime"':$PATH" node -e '\''const fs=require("node:fs"); const file=process.env.HOME+"/.storytree/secrets.json"; let value={}; try { value=JSON.parse(fs.readFileSync(file,"utf8")); } catch (error) { if (error.code!=="ENOENT") throw error; } value.CLAUDE_CODE_OAUTH_TOKEN=process.env.STORYTREE_NEW_CLAUDE_TOKEN; const temporary=file+".new"; fs.writeFileSync(temporary,JSON.stringify(value,null,2)+"\n",{mode:0o600}); fs.renameSync(temporary,file);'\'''
  if [ -n "$apply" ]; then
    printf '%s\n' "$new_token" | runuser -u "$pool_user" -- sh -c "$script"
  else
    run runuser -u "$pool_user" -- sh -c "$script"
  fi
}
join_projects() {
  run_as 'set -eu; for spec; do name=${spec%%:*}; project=${spec#*:}; if [ "$name" = factory ]; then destination="$HOME/.storytree/your-factory"; else destination="$HOME/code/$name"; fi; if [ -d "$destination/.git" ]; then (cd "$destination" && pnpm storytree doctor --join "$project"); fi; done' storytree03:storytree storytree-website:storytree-website reward-access-website:reward-access-website docflow:docflow little-forest:little-forest storytree-bench-slopcode:storytree-bench-slopcode factory:voice
}

render_backup_unit() {
  run "$node_dir/node" -e 'const fs=require("node:fs"); const [template,destination,owner,source,receipts]=process.argv.slice(1); const quote=(value)=>JSON.stringify(value); const text=fs.readFileSync(template,"utf8").replace("@OWNER@",owner).replace("@BACKUP_SOURCE@",quote(source)).replace("@RECEIPTS@",quote(receipts)); fs.writeFileSync(destination,text,{mode:0o644});' "$here/storytree-library-backup-status.service" "$systemd_dir/storytree-library-backup-status.service" "$owner" "$backup_source" "$receipts"
}

render_launcher() {
  local rendered="$owner_home/.storytree/storytree-agent"
  run runuser -u "$owner" -- sh -c 'set -eu; while IFS= read -r line || [ -n "$line" ]; do case "$line" in pool_user=storytree-agents) printf "pool_user=%s\n" "$3" ;; *) printf "%s\n" "$line" ;; esac; done < "$1" > "$2"; chmod 700 "$2"' sh "$here/storytree-agent" "$rendered" "$pool_user"
  run install -o root -g root -m 0755 "$rendered" /usr/local/bin/storytree-agent
}

setup() {
  if [ -z "$pool_home" ]; then
    run useradd --system --user-group --create-home --shell /usr/sbin/nologin "$pool_user"
  fi
  run usermod --add-subuids 100000-165535 --add-subgids 100000-165535 "$pool_user"
  install_runtime
  generate_deploy_keys
  upload_deploy_keys
  clone_projects
  write_settings
  install_user_units
  if [ -n "$apply" ]; then
    run "$helper" --agents "$pool_user" --app-files "$app_files" --node "$runtime/node" --apply
  else
    run "$helper" --agents "$pool_user" --app-files "$app_files" --node "$runtime/node"
  fi
  if [ "$linger" = yes ]; then
    run systemctl restart "user@$pool_uid.service"
  else
    run loginctl enable-linger "$pool_user"
  fi
  run_as 'set -eu; pool_uid=$(id -u); XDG_RUNTIME_DIR="/run/user/$pool_uid"; DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"; DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"; export XDG_RUNTIME_DIR DBUS_SESSION_BUS_ADDRESS DOCKER_HOST; if command -v dockerd-rootless-setuptool.sh >/dev/null 2>&1; then command -v docker >/dev/null 2>&1 || { printf "docker is required when dockerd-rootless-setuptool.sh is installed\n" >&2; exit 1; }; dockerd-rootless-setuptool.sh install; docker info >/dev/null; fi'
  new_library_role
  join_projects
  store_claude_token
  run install -d -o "$owner" -g "$owner" -m 0755 "$receipts"
  render_backup_unit
  run install -o root -g root -m 0644 "$here/storytree-library-backup-status.timer" "$systemd_dir/storytree-library-backup-status.timer"
  run runuser -u "$owner" -- "$node_dir/node" "$here/library-backup-status.mjs" "$backup_source" "$receipts"
  run systemctl daemon-reload
  run systemctl enable --now storytree-library-backup-status.timer
  render_launcher
  run chmod 700 "$owner_home"
}

remove_setup() {
  run rm -f /usr/local/bin/storytree-agent "$owner_home/.storytree/storytree-agent"
  if [ -n "$pool_home" ]; then
    run_as 'set -eu; rm -f "$HOME/.config/systemd/user/factory-health.service" "$HOME/.config/systemd/user/factory-health.timer" "$HOME/.config/systemd/user/session-manager.service" "$HOME/.config/systemd/user/session-manager.timer" "$HOME/.config/systemd/user/bench-sweep.service" "$HOME/.config/systemd/user/bench-sweep.timer" "$HOME/.config/systemd/user/factory-health.service.d/library-backup-receipts.conf" "$HOME/storytree-lanes/run-lane.sh"'
  fi
  if [ -f "$systemd_dir/storytree-library-backup-status.timer" ] || [ -L "$systemd_dir/storytree-library-backup-status.timer" ]; then
    run systemctl disable --now storytree-library-backup-status.timer
  fi
  run rm -f "$systemd_dir/storytree-library-backup-status.service" "$systemd_dir/storytree-library-backup-status.timer"
  run systemctl daemon-reload
  run "$node_dir/node" -e 'const fs=require("node:fs"); const path=require("node:path"); const root=process.argv[1]; if (fs.existsSync(root)) for (const entry of fs.readdirSync(root)) if (/^[0-9]{8}T[0-9]{9}Z-[0-9a-f]{8}$/.test(entry)) fs.rmSync(path.join(root,entry),{recursive:true,force:true});' "$receipts"
  if [ -f "$systemd_dir/storytree-github-token.service" ] || [ -d "$helper_copy" ]; then
    if [ -n "$apply" ]; then
      run "$helper" --undo --agents "$pool_user" --apply
    else
      run "$helper" --undo --agents "$pool_user"
    fi
  fi
}

if [ -n "$undo" ]; then
  remove_setup
else
  setup
fi
