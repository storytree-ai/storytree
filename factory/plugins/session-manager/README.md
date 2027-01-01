# session-manager

The session manager's scheduled runs on the Mint box (storytree increment_66a955daf6f8, arc_58bfeead11d5).

- `SKILL.md`: its instructions, the box's copy of the laptop's scheduled task
  (`%USERPROFILE%\.claude\scheduled-tasks\mint-box-overnight-manager\SKILL.md`). Each place the box differs is
  marked "ON THE BOX": no `ssh mint` hop, the log and `recent-work.md` local in the pool's lanes folder (`lanes`; `~/.storytree/agent-pool` where a pool configuration names none,
  `~/storytree-lanes` on a machine with no configuration), no laptop
  health line, and laptop sessions are not messaged (the box cannot reach them).
- `src/run.ts`: one run. It writes `manager-runs/manager-run-<UTC time>.brief.md` in that folder from `SKILL.md`,
  runs it through that folder's `run-lane.sh` to its end (`.log`, `.err` beside it) and writes `.ended` with the
  exit code, waits up to an hour for background work the engine leaves, and adds a short paragraph to `overnight-log.md` itself when a run ended without writing its own. Tests: `pnpm --filter session-manager test`.
  When the box's pool names projects besides storytree (`projects` in `~/.storytree/agent-pool.json`), the brief ends
  with each one's checkout, and the run reads and acts on each project's plan from there; a voice-started run is told
  the same (`plugins/voice/src/commit.ts`). Storytree alone, the brief is `SKILL.md`'s as before.
- A user manager restarted outside the desktop session starts with a bare `PATH` (storytree increment_fb0cd0c4370a), so a run
  puts its own node and `~/.local/bin`, where claude lives, first on `run-lane.sh`'s. An engine still not found is said in
  the run's log and told to the owner once an outage, by a mark beside the runs.
- `src/pool-config.mjs` passes the pool's configuration reader through, so that this package's TypeScript reads it with the
  types beside it (storytree increment_d787b7c05882).
- `src/wakes.mjs`, `src/bins/session-manager-run.ts`: one manager run at a time, under the `session-manager-run` lease
  (a second taker is refused and starts no engine; voice's runs take none). `--woken` is the watcher's run, started when
  a claim held for a pull request blocks work: it carries the wakes the watcher wrote under `manager-runs/wakes`, in its
  brief's WAKES section. With the lease core down a scheduled run goes on and says so; a woken one starts none and
  leaves its wakes for the next run.
- `box/session-manager.service` and `box/session-manager.timer`: the run twice a day, at 09:15 and 21:15 box time (ADR-1610).

## Install (does not start anything)

```bash
cp ~/code/storytree03/factory/plugins/session-manager/box/session-manager.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
```

## Cut-over (the owner's call; never while the laptop's task is on)

The laptop's scheduled task and this timer must never both be on: each run releases claims, starts the pool and
runs the due processes, so two would do each twice.

1. On the laptop, turn off the scheduled task "Session manager" (Claude app, Scheduled tasks).
2. On the box: `systemctl --user enable --now session-manager.timer`, then `systemctl --user list-timers session-manager.timer`.

Back again: `systemctl --user disable --now session-manager.timer`, then turn the laptop's task back on.
