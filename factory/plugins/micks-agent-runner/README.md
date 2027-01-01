# Mick's agent runner (`micks-agent-runner`)

Mick's own agent runner, standing in for storytree's part `agent-pool` (ADR-1216 D4). It is a copy of storytree's
`packages/agent-pool` (story_b2051c0f7372) taken once, at storytree commit abec557 (2026-11-03): the dispatcher, the
lane runner and its engine switch, the watcher and hand-over, the feed and the health readings. From then on it is his
to maintain: a base fix does not reach it by itself, and carrying one across is this plugin's own increment.

What is his, on top of the copy:

- **His configuration**, `box/agent-pool.json`: the Mint box (`machine mint`, its checkout and lanes folder), Codex on
  gpt-6-astra, Claude on claude-opus-5-6, the switch at 95% of Codex's weekly allowance, the watcher's limits (2 fixes
  per red, 6 per pull request, a look every 60 s). A machine of his runs on it when it names no configuration of its own
  (no `AGENT_POOL_CONFIG`, no `~/.storytree/agent-pool.json`). The default checkout is the storytree repository this
  plugin stands in. The lanes' commit identity is not in this file but in the machine's own
  `~/.storytree/agent-pool.json`, else git's own configuration.
- **The briefs** (`src/pool-brief*.md`), naming the Mint box, his engine rule and, for voice alone, his factory
  repository in the factory-lane rule; a lane hands its pull request over with this plugin's `watch.mjs` (`{runner}` in a brief).
- **The box's lane scripts**, `box/run-lane.sh`, `box/launch-pool-hand.sh` and `box/launch-pool-after.sh`, versioned from
  the copies the box ran from `~/storytree-lanes` and pointed at this plugin's runner (`box/launch-pool.sh` is retired
  with the loop it ran).
- **The box's git ssh**, `box/ssh-retry.sh`: it retries GitHub's transient publickey refusal of a deploy-key alias
  (`github.com-*`), up to 10 tries 15 s apart, and passes every other host and failure through. `box/setup-git-ssh.sh`,
  run from storytree's shared checkout, makes it git's ssh (`core.sshCommand` in the box user's global git config).
- **The laptop's hand-over over ssh to the box**: `node src/watch.mjs handover <pr> <increment>` from the laptop runs
  this plugin's `watch.mjs hand` on the box (`factory/plugins/micks-agent-runner/src` of the box's
  checkout), in that checkout.
- **A cloud lane** reads `src/pool-brief-cloud.md`, then `src/pool-brief.md` beside it for a build (a question prep reads
  the first alone). While the library is out it waits with `src/library-wait.mjs`, and after an hour leaves its report
  with `src/lane-report.mjs`.
- **The cloud lanes' reports**, `src/lane-reports.mjs` (ADR-1628 D2): the box's dispatcher looks in the
  `<project_id>-lane-reports` bucket at most every 5 minutes, with the reader's key at
  `~/.storytree/lane-reports/reader.json`, and records each report once, quoted as data, on its increment and on its
  lane's row in `pool-cloud.json`. It deletes nothing (the bucket's lifecycle rule does), and `src/health.mjs` says how
  collecting stands.
- **The lanes folder's sweep**, `src/sweep.mjs`: deletes a lane's logs and sessions (`pool-`, `night-`, `mintlib-`, `gate-`) unchanged
  for 30 days, gzips a lane `.log` unchanged for a day, caps `factory-health/timer.log` at 10 MiB and keeps everything else;
  `node src/sweep.mjs [--dry-run] [--lanes <dir>]` sweeps the configured lanes folder, or `<dir>` (a dry run prints and changes nothing);
  `node src/sweep.mjs install [--dry-run]` makes the daily systemd user timer. `--help` prints the usage, and any other
  argument, or a `--lanes` with no folder, is refused with it; neither changes anything.
- **The GitHub token helper**, `src/token-helper.mjs`, installed by `box/token-helper/install.sh` as a fixed copy
  run by a user of its own, which holds the App's key and hands out one-hour tokens over a local socket. A home whose App
  folder holds `helper.sock` takes its token from it. As root, `install.sh --agents <user> --app-files <folder>` prints the
  commands (the dry run) and `--apply` runs them (`--node <node>` names the node copied);
  `install.sh --undo --agents <user> [--apply]` takes it out, leaving the helper's user and its copy of the App's files.
  A process takes up a new group only when it starts from a fresh login, and a lingering user's systemd manager outlives a
  login: install the helper before the agents' user is given lingering, or restart its `user@<uid>.service` afterwards.
  A changed helper reaches the box only by running the installer again.
- **Its own story**, `plan.json` ("Mick's agent runner", imported with `storytree plugin import-plan micks-agent-runner`):
  only the promises this plugin alone keeps, the laptop's dispatcher (capability 10) and the box's git ssh (capability
  11), numbered past every number the copied base tests name, so a copy never credits it; the copy's own tests keep the
  base Agent runner's numbers and are recorded on no story (question_54a7a7d54042).
- **Its own code version**: the dispatcher and the watcher restart when this plugin's code changes in the checkout
  it stands in (`factory/plugins/micks-agent-runner/src/...`), not when storytree's own pool code does.

It reaches storytree only through the packages' declared entries, the Claude Code mod's among them, as a package of
storytree's own workspace. Its manifest declares the same services (`dispatcher`, `watcher`), with `project-ci` of its
own, and the same interface (`./launch`, `./runner`) as the base module, so with `storytree settings set module agent-pool plugin micks-agent-runner`
the service host runs these services under the same names and experiments' dispatcher resolves these entries.
The Mint box has run it in that place since 2026-11-03. Its tests run with
storytree's (`pnpm test factory/plugins/micks-agent-runner`), in storytree's CI.

## The pool user's first sudo sitting

From the storytree checkout, `box/pool-user/install.sh` prepares `storytree-agents` without starting or reconfiguring PostgreSQL, the existing pool, or the new pool's dispatcher, watcher, service host and agent timers. It defaults to owner `mickh` through `SUDO_USER`, pool user `storytree-agents`, the owner's Node 24 and Claude installations, and the owner's existing GitHub App folder. `--owner`, `--pool-user`, `--node-dir`, `--claude` and `--app-files` override those inputs. Every sitting is dry-run-first:

    sudo factory/plugins/micks-agent-runner/box/pool-user/install.sh
    sudo factory/plugins/micks-agent-runner/box/pool-user/install.sh --apply

The apply installs a complete fixed Node/pnpm runtime and fixed Claude under `/opt/storytree-agents`, the confined account and subordinate id ranges, the six project checkouts (`storytree03`, `storytree-website`, `reward-access-website`, `docflow`, `little-forest` and `storytree-bench-slopcode`), and the separate `HuaMick/storytree-factory` clone at `~storytree-agents/.storytree/your-factory`. `reward-access-website` clones over HTTPS; the other clones use these newly generated deploy keys, whose contents the installer never prints:

- `~storytree-agents/.ssh/storytree_deploy.pub` for `storytree-ai/storytree`
- `~storytree-agents/.ssh/factory_deploy.pub` for `HuaMick/storytree-factory`
- `~storytree-agents/.ssh/website_deploy.pub` for `storytree-ai/storytree-website`
- `~storytree-agents/.ssh/docflow_deploy.pub` for `storytree-ai/docflow`
- `~storytree-agents/.ssh/little_forest_deploy.pub` for `storytree-ai/little-forest`
- `~storytree-agents/.ssh/storytree-bench-slopcode_deploy.pub` for `storytree-ai/storytree-bench-slopcode`
- `~storytree-agents/.ssh/storytree-bench-lhtb_deploy.pub` for `storytree-ai/storytree-bench-lhtb`

`--upload-deploy-keys` adds a dry-run/apply registration pass for the six private clones, using the selected owner's existing GitHub CLI configuration in that owner's `.config/gh`:

    sudo factory/plugins/micks-agent-runner/box/pool-user/install.sh --upload-deploy-keys
    sudo factory/plugins/micks-agent-runner/box/pool-user/install.sh --upload-deploy-keys --apply

The pass checks each missing clone's repository for the generated key's exact type and base64 body, ignoring the `.pub` comment. An already registered exact key is accepted, a missing key is added through `gh repo deploy-key add`, and a failed or mismatched registration leaves that clone for a later sitting without printing the key's contents. Alternatively, upload those public keys to the named repositories manually, then repeat the ordinary dry run and apply. Existing users, keys, configuration and credentials survive a rerun; a clone whose key was not registered is left for the rerun. Each checkout gets its own unnamed `storytree doctor --join <project>` approval, never mint's existing identity or trunk approvals.

After `claude setup-token`, put the new token through hidden standard input rather than an argument or a log:

    read -rsp 'New Claude token: ' CLAUDE_TOKEN; printf '\n'
    printf '%s\n' "$CLAUDE_TOKEN" | sudo factory/plugins/micks-agent-runner/box/pool-user/install.sh --apply
    unset CLAUDE_TOKEN

The installer creates the `storytree_agents` library login and the pool-specific read-only `storytree_agents_study` login. The pool password is newly generated, reaches only the pool user's restrictive sign-in files, and is not copied from the owner. The study sign-in is saved as `storytree-study` in the pool user's `.pg_service.conf`, not in the owner's service file. No engine, cloud, evidence, backup or GitHub App credential is copied; replacement engine/cloud/evidence credentials belong to the rehearsal and drained cutover.

The receipt exporter runs as the selected owner from the selected backup folder and mirrors only `manifest.json` and `uploaded.json` into `/var/lib/storytree-library-backup-receipts`. The new user's disabled `factory-health` service receives that folder through `STORYTREE_LIBRARY_BACKUPS`; the backup database files and Google credential stay with the owner. The owner's home is closed only after the first export succeeds. `sudo storytree-agent` starts an interactive Claude Code session as the selected `--pool-user` using only the fixed root-owned Claude, from that user's `code/storytree03`; it starts no pool machinery.

Bounded undo has the same two-step form and preserves both users, subordinate ids, database roles, clones, keys, App files and credentials. It removes only this sitting's launcher, disabled user units, receipt units and timestamp-id receipt entries, preserving foreign receipt files and folders, then calls the fixed token-helper installer's own undo. It never reopens the owner's home or starts the old pool:

    sudo factory/plugins/micks-agent-runner/box/pool-user/install.sh --undo
    sudo factory/plugins/micks-agent-runner/box/pool-user/install.sh --undo --apply

The later drained sitting moves the service host, dispatcher, watcher, timers and agents together; this first sitting does not perform that cutover.

## The machine file (ADR-1066 D2 G, ADR-1179, ADR-1216 D1)

A machine configures the pool in its own file, `~/.storytree/agent-pool.json`, or the file `AGENT_POOL_CONFIG` names; a
machine of Mick's with neither runs on `box/agent-pool.json`. Every field may be left out. `~` is the home folder of the
machine reading the file.

- `machine`: the ssh host the pool runs on, which a hand-over from any other machine reaches; none, and a hand-over works
  only on the pool's own machine (or through the library). A machine file that names none takes the box's `machine` and
  `machineCheckout`; a file `AGENT_POOL_CONFIG` names is read as it is.
- `checkout`: the shared checkout every lane's worktree is cut from and the watcher runs from; by default the storytree
  repository this plugin stands in (in a factory clone, the one its `storytree` link names).
- `machineCheckout`: the pool's checkout on `machine`, as written there (its own `~`), where a hand-over over ssh runs; by
  default `checkout`.
- `lanes`: the folder of briefs, logs, hand-offs and the pool's controls; by default `~/.storytree/agent-pool`. The box's
  scripts and units ask `node src/lanes-folder.mjs` for it.
- `briefs`: a folder whose `pool-brief*.md`, where it holds one, a lane is briefed with in place of the one in `src/`; by
  default none.
- `addDirs`: folders each engine may write besides its worktree (the lanes folder is always one).
- `sessions`: pins the cap on engines running at once (the lanes folder's `night-max-lanes` overrides it live); by default
  none, and no count bounds them: the box's free CPU and memory above the reserve do (ADR-1463).
- `reserve`: `{ cores, memory }`, kept free for the session manager, voice and anything else that must stay responsive, and
  which no engine starts into (memory in bytes or a size such as `"6G"`); by default one engine's share, 2 cores and 3 GB.
- `testLine`: described under "The box's dispatcher and watcher" below.
- `laneMemory`: the memory each lane's scope may use (bytes, or a size such as `"12G"`), past which the kernel kills that
  lane alone (runner 1.27); by default the machine's memory less the reserve's. `laneCpu`: its scope's CPU ceiling (29.1).
- `credentialEnds`: `{ laneToken, cloudflareAccess }`, the end date (`"YYYY-MM-DD"`) of each box credential that does not say
  its own, read by pool health (capability 21); by default none.
- `engines`: `{ codex: { model }, claude: { model }, kimi: { model, baseUrl, backoffMinutes }, switchAt, override, alwaysOn,
  fallback }`. The model each engine runs (none, the engine's own default; kimi's is `k3.1-pro`); the share of Codex's weekly
  allowance at which lanes switch to Claude (by default 100, when it is spent); the engine every lane is forced to (`codex`,
  `claude`, `kimi` or `kimi-first`; by default none, and the allowance decides); Kimi Code's endpoint (by default
  `https://api.kimi.ai/coding/`) and the minutes its refusal holds kimi lanes back (by default 60). `alwaysOn` and `fallback`
  are capability 22's (22.9 to 22.12), compiled from the library's pool policy.
- `identity`: `{ name, email }`, who a lane's commits are by when its environment sets no git identity; by default none, and
  git's own configuration decides. Read only whole.
- `watcher`: `{ fixesPerRed, fixesPerPullRequest, intervalSeconds }`; by default 2, 6 and 60.
- `machineOnly`: `true`, and the dispatcher takes only work whose machine field names this machine, plans no arc (ADR-1179
  D2), and starts a lane only while plugged in and while the library and GitHub answer (D3), acting on GitHub as the
  machine's own login where every other pool acts as automation's App; by default false. A laptop's is written by
  `windows/register-laptop-pool.ps1`.
- `projects`: `[{ name, checkout, checks, review }]`, the storytree projects the pool serves, each from its checkout on this
  machine; storytree's may leave its checkout out, any other must name one, with the `checks` its lanes run before they open
  a pull request, in order, and its `review`. The watcher lands and fixes each one's pull requests in its own repository and
  library (4.49). By default, or empty, storytree alone.
- `cloud`: `{ enabled, cap, trigger, reviews }`, the trial overflow into Claude Code cloud sessions while the box is
  saturated (ADR-1264): on only with `enabled: true`, at most `cap` cloud lanes at once (by default 2), fired through the
  cloud task's API trigger `trigger` (a `trig_` id, or `CLOUD_TRIGGER_ID` in `~/.storytree/secrets.json`, beside its token
  `CLOUD_TRIGGER_TOKEN`). Switched on, it still fires nothing until `reviews: true` says the cloud environment loads the
  plugin that provides storytree quality (3.47).

The running dispatcher reads `projects` and `sessions` again as it runs, so an edit to either reaches its next survey; an
edit to any other field restarts it once its running lanes end (3.39), and the watcher between two looks. The environment
variables `LANES_DIR`, `CODEX_STOP_AT`, `WATCH_BOX_HOST`, `WATCH_FIX_LIMIT`, `WATCH_FIX_CAP` and `WATCH_INTERVAL_S` still
override the file.

## Why it is built the way it is

**The watcher reads releases, the exemptions list and Node.js itself.**
- It retries a stopped release (4.16) rather than a workflow beside `rerun-unrun.yml`: the once-only retry and the alarm read
  the same runs and attempt numbers, so one reader decides both and its decisions are tested, where a workflow's shell would
  be untested. A box that is down retries nothing, but then it starts no lanes either. `rerun-unrun.yml` still reruns a CI
  job no runner took.
- It tells the owner each change on main to `.github/secret-check-exemptions.txt` (question_82ab3da6eb69: awareness, not
  prevention). It reads main's history rather than the pull requests handed to it, because a change can reach main by a pull
  request no lane handed over. Each FYI is about `<list>@<sha>`, asked of the library first, so a change is told once and
  none is missed while the box was down.
- It is the detector for these, not a scheduled process: it runs on the box all the time with no model.
- A look loop given another folder than the box's (a test on the box) gets no release, exemption, Node.js or project reader:
  it would start the box a real fix session and write to the real library.

**Its numbers.**
- A commit green on main waits 2 hours for a release before the alarm: the 90th percentile gap was 2.8 hours and the median
  44 minutes (ADR-1032).
- A red only the runner caused is rerun up to 4 attempts: main's run 39460677369 needed three.
- The macOS and week-behind nightlies are missing after 26 hours: a night between runs plus GitHub's schedule delay (13.2,
  13.6).
- The captures nightly is missing after 30 hours (13.9): its scheduled runs begin hours after their 04:23 UTC cron, and two
  began 26 hours 11 minutes apart (27 to 28 December 2026), so at 26 it would start one while a late scheduled one was
  still due.
- To watch another nightly, add one entry to `NIGHTLIES` in `src/release-watch.mjs`.

**The watcher's order of work.**
- It clears an increment's event wait before its fix session claims the increment, so the hand-off, not the wait, keeps the
  dispatcher from starting a second session in between.
- It merges conflicts one at a time, lowest pull request first: siblings that conflict on one file would refuse each other's
  claims (4.15).
- It writes a session's start, or a question's, down before making it, so a watcher stopped in between finds it on restart
  and looks for it (4.58, 4.59, 4.62).
- GitHub names one actor for every rerun, so the watcher's own record of its reruns tells them apart (4.27).

**Restarts.** `POOL_CODE` in `src/queue.mjs` and `WATCH_CODE` in `src/watch.mjs` name the files whose change restarts the
dispatcher and the watcher's look loop. When one of those files comes to import another, name the new file there too.

**Processes.**
- The lane runner forwards SIGTERM and SIGINT to its engine and handles no other signal, so the dispatcher's service stops
  the dispatcher with another one and its lanes run on.
- Near a scope's memory limit the kernel swaps a growing process's pages out, so its resident memory alone understates it:
  the runner's reading of the largest processes counts swap too (1.31).
- systemd keeps a failed scope loaded until it is reset, so the runner resets it once it has read how it ended.
- Pool health reads the lag box's systemd unit because the unit's first steps (the checkout's fetch, its install) run before
  `lag-box.mjs` could record a failure of its own (18.1).

**Windows.** `pnpm` is a `.cmd` there, which `execFile` cannot start without a shell that would mangle the arguments, so
storytree's command line runs through node. Creating a lock file is refused with EPERM while a holder's file is still being
removed, and that is waited on as a held lock.

**Loading.** A plugin's modules are loaded as plain JavaScript with no top-level await. `src/reclone.mjs`, `src/watch.mjs`,
`src/sweep.mjs` and `src/github-app.mjs` also run under plain node, so what they load at the top must too.
`@storytree/file-replacement` does, since node strips its types; storytree's library and session management need tsx, so
they are imported only where they are used.

## The lane login (ADR-1175)

A lane runs only on the lane token: `CLAUDE_CODE_OAUTH_TOKEN`, from the runner's environment or
`~/.storytree/secrets.json` on the box, made with `claude setup-token`. Without it the runner starts no engine,
exits 75 so the lane stays queued, and asks the owner once in the library to make a new one. Every engine it starts
carries `ENABLE_CLAUDEAI_MCP_SERVERS=false`, so no claude.ai connector loads, and `node src/health.mjs` flags a lane
whose engine started with any tool server other than storytree, and a stored claude.ai login
(`~/.claude/.credentials.json`) on the box.

The box's own `~/.claude/settings.json` also sets `"disableClaudeAiConnectors": true`. That is a setting of the box,
never of this repository.

## As a part, started as services (ADR-1216 D3)

Its manifest makes it the part `agent-pool`, declaring three services, `dispatcher` and `watcher` (run always) and
`project-ci` (every 5 minutes), that the service host runs once a machine turns them on (`storytree settings set service
agent-pool/dispatcher on`, and the same for `agent-pool/watcher` and `agent-pool/project-ci`), the first two in place of
the keeper below. The dispatcher and the watcher each adopt their process when one already runs, and start it in a
systemd scope of its own when the host runs under systemd, so the host's restart kills no lane.
Stopping the dispatcher's service ends the dispatcher alone; its lanes run on and finish. A dispatcher held after
exit 75 is let go by `storytree services restart agent-pool/dispatcher`. The service host names the part as a
development dependency, so switching the agent runner off takes its services off without taking the host's own
`services` commands with it. Its dependents reach it only through its declared interface (`storytree.declares`:
`./launch` for the ready pool, `./runner` for the lane runner), resolved by `agentRunnerEntry` in `src/interface.mjs`,
which answers with a stand-in plugin's entry while the part is switched off.

## The box's dispatcher and watcher (ADR-1216 D3)

On the Mint box the service host (`storytree-host.service`, a systemd user unit kept past logout by lingering) runs
the two services, turned on in the box's settings (`storytree settings set service agent-pool/dispatcher on`, and the
same for `agent-pool/watcher`). They replace the crontab keeper (`keep.mjs`, increment_89c736caa64a) and the
`launch-pool.sh run` loop, both retired. `pause.mjs` writes `pool-stop`, which the dispatcher's service reads as "leave it
stopped"; `pause.mjs resume` removes it and starts nothing itself. `storytree settings set module agent-pool off` stops
the part's services (a stand-in's run under the same names, if one is named).

The dispatcher starts no new lane while the whole test runs waiting on the heavy-run lock number the pool configuration's `testLine` or more (a whole number of 1 or more, by default 8; a `machineOnly` dispatcher is not held; ADR-1625).

The service `project-ci` (`storytree settings set service agent-pool/project-ci on`) reads the newest finished main run
of `storytree.yml` of each project in the pool configuration that names a `checkout` into its verified health, signed in
to GitHub as the watcher is, and keeps the runs it has read in `project-ci.json` in the lanes folder. It reports a project
with no green part a day after a green main run, and keeps what it reported beside `project-ci.json`.

## The laptop's dispatcher (ADR-1179)

Carried across from storytree's `packages/agent-pool/windows` (storytree increment_67030b3fcef6), in `windows/`:
`laptop-pool.ps1`, the loop the logon task runs, and `register-laptop-pool.ps1`, which the owner runs once to register
it. Both run this plugin's own `src/launch.mjs` (found beside the script's folder, so in whichever checkout the
script is run from), never storytree's, with the laptop's storytree checkout (`-Checkout`, a git worktree of the joined
checkout) as the working directory, where tsx and the lanes' worktrees come from. Register it from a storytree checkout
kept on main, so the task runs the plugin's code on main:

    powershell -ExecutionPolicy Bypass -File factory\plugins\micks-agent-runner\windows\register-laptop-pool.ps1 -DryRun

The registration refuses, dry run included, a checkout or a plugin with no install and a checkout from which this
plugin's `launch.mjs probe` refuses; `-Node` names the node the task runs (by default the one on the path). Pause the
loop with `pool-stop` in the lanes folder, as on the box. Their tests (10.1, 10.2) run in Windows PowerShell 5.1 against
a stand-in node and are skipped off Windows.

The machine file the registration writes names no box, so this plugin's pool-config.mjs gives a machine file naming
none the box from `box/agent-pool.json` (machine and machineCheckout): the laptop's hand-over reaches the box with no
hand-written config.
