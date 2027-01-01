# The stable acceptance run on the old laptop (increment_82ef0ee2a9c9, ADR-1032 D6)

Before stable moves, a model-driven user on the old laptop installs that exact build the way a first user
would and builds a project end to end; when that passes, the owner gets one yes-or-no question, and his yes pins it.
This folder holds the run (`harness/run.sh`), its judge (`harness/judge.sh`, `harness/criteria.md`) and the routine
that starts it every fortnight (`harness/fortnight.sh`, installed on the Mint box by `harness/install-timer.sh`).
Evidence stays out of the repository's history: each run writes `stable-acceptance/<stamp>-<version>/` in the pool's lanes folder
on the Mint box.

## Status, 2026-10-16

The whole run works on the old laptop with 0.3.1474 (`20261016T042441Z-0.3.1474` on the Mint box): a fresh user installed
exactly that build with the stable one-liner, the app opened, the user's Claude Code passed the connection check and
built the tip calculator, its 8 tests passed again under the run's own `npm test`, its feedback went into the Send
feedback page, cleanup left the laptop as it was, and the judge passed six of seven criteria. It failed criterion 4:
the agent planned nothing in storytree ("you only asked for the connection check and the app"), though the first-run
guide promises a story appears as the agent plans. That is the product's gap, not the run's, and it is
increment_5f4c0ba16db3; until it lands, every candidate fails the run and nothing is put to the owner.

One run takes about 5 minutes (the user's turns about 1) and about $0.53 at list price, the judge $0.10 of it
(`cost.mjs`): cheap enough for the weekly cadence the owner offered (`STABLE_ACCEPTANCE_INTERVAL_DAYS=7`). The timer
is installed on the Mint box (`stable-acceptance.timer`), counting the fortnight from this run.

## What one run does

| Phase | As whom | What |
|---|---|---|
| before | owner's SSH login | `state.ps1` snapshot; `user.ps1 sweep` removes any user and profile an earlier run left |
| upgrade-user | owner's SSH login | `user.ps1 create`: a second fresh user `st-u<build>-<MMDDHHMM>` for the upgrade check, which names the previous stable (`STABLE_ACCEPTANCE_PREVIOUS`, kept in the run folder as `previous`); none named writes `UPGRADE: HARNESS:` and skips the rest of the check |
| upgrade-prepare | the upgrade user | the same Claude Code and Node as `prepare`; no sign-in is needed |
| upgrade-install | the upgrade user | the stable one-liner with the previous stable's version |
| upgrade-seed | the upgrade user | the app opened and Claude Code connected with its Connect button; then `steps/upgrade-seed.ps1`: a project `~\seedlib` set up with an arc and an increment written, and `idle-after` and the arcs surface changed; a seed that fails writes `UPGRADE: HARNESS:` |
| upgrade | the upgrade user | `steps/upgrade.ps1`: the build's own setup from its release's `latest.yml`, its sha512 checked, run over the install with the arguments the app's updater gives it (`--updated /S --force-run`); a setup that fails writes `UPGRADE: FAIL:` |
| upgrade-check | the upgrade user | `steps/upgrade-check.ps1`: the arc and increment read back, the settings as set, `claude mcp get storytree` connected and the hooks registered; writes the run's one `UPGRADE: PASS` or `UPGRADE: FAIL:` line |
| upgrade-after | owner's SSH login | the upgrade user's evidence fetched into `upgrade/` and the user removed |
| user | owner's SSH login | `user.ps1 create`: a standard local user `st-<build>-<MMDDHHMM>` with a random password nobody keeps, the right to log on as a batch job, and an on-demand task `st-acc-<user>` |
| prepare | the fresh user | Claude Code from its own installer and Node LTS from nodejs.org, both on the user's PATH; the project folder `~\tipjar` the turns start in; the run's token put in the run folder |
| signin | the fresh user | a one-word `claude -p` call on the run's token: a user its Claude Code does not answer (a bad or expired token, a usage limit) stops the run with `PRECONDITION:` in `run.log` and exit 4, removes the user and judges nothing |
| install | the fresh user | the stable one-liner with `STORYTREE_ACCEPTANCE_VERSION`; it asks nothing |
| app | the fresh user | the app reopened with a DevTools port on 127.0.0.1; a screenshot of first open |
| setup | the fresh user | the app's first-open steps the installer leaves to it: Connect Claude Code on the guide, then `~\tipjar` added as the guide offers in a terminal (`storytree doctor --set-up tipjar`, `steps/project.ps1`: its Add a project… button opens Windows' folder picker, which DevTools cannot reach); a screenshot after each |
| turn1 | the fresh user | the first-run guide's steps: the connection check, then a small tip calculator with tests (`prompts/turn-1.txt`) |
| shots1 | the fresh user | the forest and stories after the build |
| turn2 | the fresh user | the same session: feedback for storytree's makers and the test command (`prompts/turn-2.txt`) |
| feedback | the fresh user | that feedback typed into Help → Send feedback, then Open GitHub draft (a browser draft; nothing is submitted) |
| verify | the fresh user | in the folder turn 1 wrote the project into (`sum.mjs` reads it from the transcript, whose profile folder comes back scrubbed as `<home>`, which `verify.ps1` reads as the user's own), the tests run again by the named command and the project's library read |
| after | owner's SSH login | the user, its task, profile, run folder and logon right removed; `state.ps1` again and diffed |
| judge | Mint box | `judge.sh`: a separate `claude -p` (Sonnet, read-only tools) against `criteria.md`; exit 0 only on PASS |

`run.sh <0.3.N> [folder] [phase…]` runs them all, or only the named ones to repair a run. The upgrade phases keep
their evidence in `upgrade/`, never `ev/`, and once the run's `UPGRADE:` line is written the rest of them skip themselves.
The run exits non-zero when the judge does not pass or the last `UPGRADE:` line is not PASS.

## What the laptop taught the harness (also in process_81a7122f6849)

- **Everything as the fresh user runs from its scheduled task, never over SSH as it.** SSH as a user, or
  `Start-Process -Credential` from SSH, leaves its profile loaded; programs started over SSH end with the session
  (the one-liner's app did); and `Start-Process -Credential` from SSH's session 0 fails with 0xC0000142.
- **A standard user may not log on as a batch job on this laptop**, so its task silently never started (last result
  267011). `user.ps1` grants SeBatchLogonRight to that one user and revokes it before removing the user.
- **Windows keeps a removed user's profile loaded until a restart**, with no process or handle of the user's left.
  Its files go at once; the folder (about 5 MB of hive) goes at the first sweep after a restart. A new user with the
  name of an unremoved profile gets `<name>.<COMPUTER>` and cannot write the old folder, hence one name per run.
- **An app a step starts keeps that step's output file open** (process_81a7122f6849 step 11), so each step writes
  its own output.
- **`storytree app quit` cannot reach an app in a task's session**: the app step stops the processes under the
  install folder instead, the installer's own rule.
- **Never copy a Claude Code sign-in between users.** On 2026-10-16 a trial user given a copy of the laptop's
  sign-in refreshed it; the refresh rotated the token, and the laptop's own Claude Code was signed out until the
  owner signs in again. The run uses a token made for it (`claude setup-token`), kept on the Mint box at
  `secrets/stable-acceptance.claude-token` in that folder (or `STABLE_ACCEPTANCE_TOKEN_FILE`). A token pasted
  from a wrapped terminal line arrives with spaces in it, which Claude Code reads as no sign-in: the run strips them.
- **The run's user has no browser.** It never signed in at the desktop, so Windows refuses to open any link for it, and
  the feedback page's Open GitHub draft falls back to "copy your prepared text"; the judge counts that as taken.
- **The user needs Node**, as a developer's laptop has: the agent's test command is `npm test`, and without Node the
  run measured the laptop, not the build.

## The routine

`fortnight.sh`, from a weekly timer: every 14 days (`STABLE_ACCEPTANCE_INTERVAL_DAYS`; 7 for weekly) and only while
no pin question waits on the owner, it takes `storytree release candidate` and runs the acceptance run on it. A pass
raises "Pin 0.3.N as stable?" on arc_e75e343c4afe with the evidence folder, the verdict, the cost and the release
notes since the last pin; a yes is settled with the owner's words and that session runs `storytree release pin`.
The upgrade check runs first, as a user of its own: the pinned build, installed with a seeded library, is upgraded to the candidate as
the app's updater installs a release, and its records, settings and agent connection must read back (contract 1.23). A pass needs the
judge's PASS and `UPGRADE: PASS`; an `UPGRADE: FAIL` with a judge PASS is a regression like any other, and an `UPGRADE: HARNESS` line (or none:
the pinned build did not install or seed) files a friction about the harness, tries no other build and does not count the fortnight.
That question is the pin's evidence: this run is the fresh-install sweep the owner asked for before each formal
release (question_0e1c032af8b9), so `storytree release pin` refuses a build without it, unless `--expedited`, and
records it in the pin (contract 4.25).
A failure raises nothing to the owner: it files a friction naming a regression in that build, which `release
candidate` then passes over (with every later build, until the friction is closed), and tries the next candidate,
up to three; that friction links the Moving stable process (process_79d46c9c757d), and if it cannot be filed the
routine stops rather than run the same build again. A run with no verdict (the judge or the harness failed), a HARNESS verdict (every failed criterion the run's own, as `criteria.md` names them: its evidence looked outside the project, or a usage limit stopped a turn), or one stopped at its precondition (the run's user not
signed in), is not the build's failure: it files a friction about the harness and tries no other build. A refusal from `release candidate`
other than "no build is fit to pin" is filed as a friction too. Only a judged run counts as the fortnight's, so a run
that could not start or be judged is tried again at the next Monday's timer. The runner is a locked, detached worktree of the box's main
checkout (the worktree reaper skips locked ones; the service makes it again when missing), which project routing accepts; the
routine still approves it (`storytree doctor --join storytree`) if storytree refuses it, a friction it cannot file is said in
`routine.log`, and the judge signs in with the same token as the run's user (contract 1.17).
`cost.mjs` gives the minutes, tokens and list-price dollars of the user's turns and the judge.

Not here: the Mac acceptance run (`mac-acceptance.yml`, after every release) and Linux's, which its arc owns.
