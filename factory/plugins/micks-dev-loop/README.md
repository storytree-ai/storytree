# micks-dev-loop

Mick's dev loop (storytree's story "Mick's dev loop", story_95ed402f9bd3): the personal half of storytree's dev loop,
moved here from storytree's `packages/dev-loop`, which is gone, one group at a time (ADR-1192 D2, increment_fc3a008fe1c6).

It lives in `factory/plugins/micks-dev-loop` in storytree's repository, a package of its workspace: `pnpm test` and
storytree's CI test it, and a change to it lands by pull request, as any change to storytree does. It left the old
factory clone with micks-agent-runner, session-manager and experiments. Only voice is still checked in that clone.

It holds the guidance build, the library tools, the lag instruments, the repo-carry scripts, the evidence sweep, the coverage survey and test ratio, the heavy-run lock, and the checks storytree's `pnpm gate` adds in his checkouts, read
from the library, which storytree's CI cannot:

- `storytree guidance build` and `storytree guidance check` (contracts 4.1-4.7), which storytree's `pnpm build:guidance`
  and `pnpm check:guidance` run: CLAUDE.md's generated region, AGENTS.md, the role files and the skills, from the
  library's agent roles (`src/verbs.mjs`, `src/build-guidance.mjs`, `src/guidance.mjs`).
- `storytree library-tools export|restore|record-acceptance|fold` (contracts 5.2, 5.3, 5.5, 5.10-5.12), which storytree's
  `pnpm library:export`, `pnpm library:restore` and `pnpm record:acceptance` run: storytree's own library printed as
  read-only story and decision files into the checkout's `library-export/`, a snapshot the app took restored, an
  acceptance run's verdicts written to its contracts' verified health, and the one-time story-text fold
  (`src/verbs.mjs`, `src/export-library.mjs`, `src/library-export.mjs`, `src/restore-library.mjs`,
  `src/record-acceptance.mjs`, `src/acceptance-health.mjs`, `src/fold-story-text.mjs`).
- `storytree lag-instruments reads|desktop|box -- <flags>` (contracts 8.1-8.22), which storytree's `pnpm lag:reads`,
  `pnpm lag:desktop` and `pnpm lag:box` run: the page's reads timed over a seeded library, the catalogue's named actions
  performed on the desktop app or page against their budgets, and the Mint box's lag runs after merges, whose systemd
  timer starts `src/lag-box.mjs tick` from this folder in its runner checkout (`src/verbs.mjs`, `src/read-latency.mjs`,
  `src/desktop-lag.mjs`, `src/lag-box.mjs`, `src/lag-service.mjs`, `src/lag-seed.mjs`). They queue behind the heavy-run lock
  (`src/heavy-lock.mjs`).
- `storytree lag-instruments tailscale -- day|sample|install` (contracts 8.37-8.38): the Mint box's bytes per Tailscale
  peer, sampled every 5 minutes by a systemd user timer into `tailscale-bytes/samples.jsonl` in the pool's lanes folder, and a
  UTC day's reading that sums each peer's rises through counter resets (`src/tailscale-bytes.mjs`), so a day of the
  per-reader read report can be checked against what crossed the wire.
- `storytree repo-carry settings|releases|starting-tree -- <words>` (contracts 11.1-11.4), which the repo flip's runbook
  (process_761459dc626c) runs from the storytree checkout: the repository's settings exported to a file and diffed or
  applied to another repository, the alpha and stable releases copied byte for byte with every hash checked, and a ref's
  tree built as one commit with no parent and leak-scanned (`src/verbs.mjs`, `src/repo-carry.mjs`, `src/release-copy.mjs`,
  `src/starting-tree.mjs`).
- `storytree evidence sweep [--apply]` (contracts 10.1-10.4), which storytree's `pnpm evidence:sweep` and the session
  manager's daily routine (process_3f8bb085a782) run from the storytree checkout: the evidence recordings and screenshots
  on main whose every arc has closed and that nothing active names or reads, listed with why each stays; `--apply` deletes
  them, repoints their Markdown links at their last copy by commit and stages it (`src/verbs.mjs`, `src/evidence-sweep.mjs`).
- `storytree coverage survey [-- <packages>]` and `storytree coverage ratio` (contracts 13.2, 13.3, 13.6), which
  storytree's `pnpm survey:coverage` and `pnpm test-ratio` run from the storytree checkout: each package's numbered tests
  run under coverage, under the heavy-run lock (and, when it starts its own test Postgres, the worktree's run slot), into
  the `survey-coverage.json` the code survey reads (the browser proofs
  each story's capture records are storytree's own, `@storytree/repo-checks/coverage-map`, reached through the checkout),
  and the lines of test code per line of implementation (`src/verbs.mjs`, `src/survey-coverage.mjs`, `src/test-ratio.mjs`).
- Code review (capabilities 14-20, moved here from storytree's `packages/quality-assurance`, ADR-1209): the
  change-reviewer's `quality checks|ledger|brief|take|answer|standing|graduate` verbs and their
  `quality_*` and `graduate_check` tools, the habits card's red, green and landed build
  section, and the QA ledger's project records, which `project delete` forgets (`src/code-review`). Unlike the rest,
  these are TypeScript modules storytree's hosts load in-process, reaching storytree's packages through this plugin's
  own workspace dependencies.
- `check:guidance` (7.1, 7.2): the committed guidance matches the library, when a generated role changed or
  `pnpm run gate --guidance` declares a library-only edit.
- `check:plan-edges` (contract 7.23): a capability depending on another story's against the code's package direction.
  `storytree gate-checks plan-edges` (contract 7.36), which storytree's `pnpm check:plan-edges` runs, runs it alone.
- `check:guidance-refs` (7.29): a note, never a failure, for each path, pnpm script, storytree command or flag the generated guidance names that the checkout lacks.
- `check:owner-applies` (7.17): a branch changing a folder the owner applies by hand needs an owner wait naming it.
- `check:factory-types` and `check:factory-tests` (7.25, 7.26, 7.28, 7.30-7.33, 7.37-7.39, 7.41): a branch changing storytree's packages
  is typechecked against, and tested by, the plugins that are still only in the old factory clone, which is voice. They
  read this computer's factory folder (`STORYTREE_FACTORY`, else the folder its settings name) and leave out every plugin
  that also stands in the checkout's `factory/plugins`, and every frozen copy (one whose `package.json` has a string
  `frozen`); with no clone, or nothing left to read, they are NOT RUN with the reason.

## Switching it on

On each computer that runs storytree's gate, from a storytree checkout, whose own `factory/plugins` is preferred over
the computer's factory folder when both hold a plugin:

    pnpm storytree settings set module micks-dev-loop plugin micks-dev-loop

It is a part it adds, standing in for none of storytree's, so storytree's own dev loop keeps its other gate steps.
`pnpm storytree settings set module micks-dev-loop on` switches it back off.

## How it reaches storytree

Its manifest's script modules (`src/gate-steps.mjs`, `src/verbs.mjs`) import nothing of storytree's: each step's `when` and
command, and each verb, run this plugin's own scripts under tsx, from the root of the checkout being gated. The scripts
reach the storytree packages a check judges through that checkout's own resolution (`src/reach.mjs`), so a branch is
checked with its own storytree; the rest they take as workspace dependencies, installed by the repository's
`pnpm install`. Its tests take the repository the plugin stands in as the checkout (`STORYTREE_CHECKOUT`).

Its plan is `plan.json`: storytree's story_95ed402f9bd3 (Mick's dev loop) with its capabilities and contracts by their
numbers, imported as this plugin's own (`storytree plugin import-plan micks-dev-loop --adopt story_95ed402f9bd3` the
first time, `storytree plugin import-plan micks-dev-loop` after an edit).

## Running the repo-carry scripts

No repository on GitHub is changed without `--apply`; without it a script prints what it would do.

- `settings -- export --repo <owner/name> --out <file outside the checkout>`
- `settings -- apply --repo <target> --from <file> [--defer-checks] [--apply]`. `--defer-checks` leaves the required
  status checks off: they resolve only once CI has run on the new repository.
- `settings -- create --repo <owner/name> [--apply]`: a private, empty repository to rehearse on.
- `releases -- fetch --from <repo> --dir <folder>` and `releases -- publish --to <owner/name> --dir <folder> [--apply]`
- `starting-tree -- --option a|b [--ref origin/main] [--out <empty folder>]`

An environment is written without an empty reviewers list or a zero wait timer: a GitHub plan may refuse the rule even
when it is empty.

## The cloud sessions' access to the QA ledger

`src/code-review/ledger/cloud-session-grants.sql` is this plugin's half of the cloud account's grants (ADR-1264 D1,
contract 16.6); storytree's `infra/library-host` keeps the other databases'. It is safe to run again. Run it on the Mint
box as an account that may act as the owner of the database `storytree-quality`:

    psql -X -v ON_ERROR_STOP=1 -d storytree-quality -v cloud_role=storytree_cloud \
      -v cloud_project=storytree -f src/code-review/ledger/cloud-session-grants.sql

Without either variable the first statement fails and nothing changes. It grants what a lane's review loop writes, for
that project's rows only, through row-level security, which it enables on the six tables; the owner's accounts own the
tables, so the policies do not bind them. The account never deletes, and never owns or alters a table, so a statement
this plugin adds to its tables must be applied by the owner's account first. The last statement prints a check: every
column should be true except `removes`, `may_act_as_owner` and `may_create`.

## What the code does not say

Guidance build
- CLAUDE.md's budget is 40,000 bytes because Claude Code warns past 40,000 characters. A role file's is 36,000: 0.2's limit of
  9,000 tokens, at four characters a token.
- There are no Cursor, Gemini or OpenCode role files on purpose: they were hardly run in 0.2.
- `build-guidance.mjs` keeps its main block last: its top-level await would otherwise reach bindings not yet initialised.

Gate checks
- `STORYTREE_FACTORY=<checkout>` makes `check:factory-types` and `check:factory-tests` read another checkout of the old
  factory, for a fix to voice not yet on its main.
- `storytree check` imports only types from `@storytree/library` as it loads, and its refusal class inside the act: a
  user's CI installs this package for `check` without the library.

Lag instruments
- The Mint box runs `lag:desktop --chromium` because Electron crashes there at launch (SIGSEGV), even headless with
  SwiftShader.
- A start action settles at the time the page itself recorded when it set `data-start`. The probe also answers the page's
  bridge under `--chromium`, so its own reading of the change can come late.
- Event Timing entries arrive after the paint, so a round waits two more frames before reading them. A round with inputs
  and no entry was faster than the browser's 16 ms reporting threshold: it counts as 0, not as missing.
- Lag windows run on Sunday and Wednesday at 04:00 box time, from the timer `lag:box install` writes.
  `pnpm lag:box start` starts one now through the installed service, so it fetches, installs and releases its pauses as
  on the timer.
- A window still waiting for its first quiet box two hours after it opened, with more than half of the agent engines
  that ran at its opening still running, records NOT RUN and hands the pool back then (8.63).
- A window with work due that opens beside a running benchmark records NOT RUN and ends without holding the box. A
  benchmark is recognised by the program a process runs, straight, through a Python interpreter or through `uv run`:
  today SlopCodeBench's `slop-code run`. An agent engine whose prompt names it is not one. Add a new benchmark to the
  `BENCHMARKS` list in `src/lag-quiet.mjs`.
- `lag:box install` writes the installing shell's PATH into the systemd unit without its `node_modules` and corepack
  folders, which belong to whichever worktree ran the install, and without its `.claude/rm-guard` folders, which belong
  to one Claude session.
- On Windows a timed-out run is killed at once, so its lock wrapper cannot release the heavy-run lock; `runBounded` clears
  it afterwards.
- `tailscale-bytes.mjs` imports nothing of storytree's: its timer runs it straight from this plugin's folder.

Heavy runs, coverage and evidence
- An unreadable light-slot file is taken as half-written and live, and counts as gone only after 5 seconds.
- `reach.mjs` hands out `heavy-lock.mjs` by its real path: started through a link, it does not see that it is the script
  being run.
- Folders are resolved to real paths before coverage is matched to them: coverage and Node's test reporter name files that
  way, and macOS's temporary folder is a link.
- The numbered-test title pattern is written twice, in `survey-coverage.mjs` and `code-review/mutation/mutation.ts`:
  change both.
- The evidence sweep builds its git exclude glob from a variable: written out, storytree's test scope would read it as
  naming every evidence script.
- The Mint box's `gcloud` is not on a lane's PATH, so `~/google-cloud-sdk/bin/gcloud` is tried first.

QA ledger and review
- The library runs each schema statement once, known by its text. Append statements; never edit an applied one. A
  constraint change drops and re-adds in one `ALTER` with new text, because a repeated `DROP CONSTRAINT` would be skipped.
- The first ledger statement locks `quality_runs`, then `quality_hits`, the order a review writes them; the other order
  can deadlock with a review being recorded.
- Briefs are stored and read back, so a field added later stays optional to its readers.
- The red-run and property-run records can end in a line cut short by a run that died: readers skip a line they cannot
  parse.
- The tool is `graduate_check` because `graduate` is already the librarian's.

Mutation and weakened-test reports
- To stop a throwaway Postgres, the report first removes its `postmaster.pid`, and only the process that removed it
  signals, so no sweep signals a number the system has reused. An orphan is signalled only if its command line names the
  folder. On Windows it is ended with `taskkill`: Node's SIGQUIT there writes a crash dump first.
- The report's test run drops `NODE_TEST_CONTEXT`; with it, a report started inside a test run hands its results to that
  run. Its environment otherwise matches storytree's `packages/base-dev-loop/src/unit-run.mjs`, and its test units match
  `test-scope.mjs` beside it: change them together.
- Removing a temporary folder is best effort, because Windows can still hold files; the next report tries again. The
  checkout copy links folders as junctions, which need no privilege on Windows.
- `evidence` folders and `docs/` are skipped: their scripts are run by hand and no test reaches them.
- A weakening hit's checkout prefix ends at the first colon followed by a space: a Windows path holds a bare colon.

Tests
- Import `testing.mjs` before any plugin module: it sets `STORYTREE_CHECKOUT`, which some modules read as they load.
- `src/testing/old-factory` holds copies of the old factory's test runner and root settings, under which voice is still
  tested. Contracts 7.35, 13.10-13.12, 13.19 and 13.21-13.23 pin them there, and end when voice leaves that repository.
- On Windows a pid file can exist while empty, and pid 0 means the calling process: wait for a positive pid, not the file.
- `survey-coverage.test.mjs` writes the desktop bundle's path in two pieces so the test scope does not read it as a path
  into the real app.
- `mutation/downstream.test.ts` puts one scratch folder a level deeper than the checkout, so a link wrongly read as
  inside it resolves to nothing. A test run writes no coverage from the process its reporters run in.
- `holds.test.mjs` deletes `STORYTREE_HEAVY_LOCK_HOLDER` because the suite itself runs under the lock.
- `library-export.test.mjs` freezes `Date` to force blocks saved in one millisecond, where order once fell to random ids.
- `repo-carry.test.mjs` holds recorded `gh api` answers with every variable value replaced: replace them in any new
  recording.
