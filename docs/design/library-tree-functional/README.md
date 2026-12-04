# The library's capability graph by functional decomposition, beside today's domain-first tree

**Open [tree.svg](tree.svg)** in a browser (a PNG of it is linked from the pull request): today's tree on the left,
this proposal on the right, each part saying which of today's capabilities it is made from. The tree file is
[tree.json](tree.json).

Made for increment_d2307014f70d on arc_ae8046c94d39, so the owner can judge its look and answer
question_82d4f6d37b58 (keep domain-first, or switch to functional decomposition). It is a proposal only: no
capability, contract or edge in the plan changed, nothing is pending, and no code moved.

**What it proposes.** The library becomes 8 jobs at the top and 28 capabilities, against today's 9 and 21. Every
node is named as a job, a verb and a noun. Health record moves inside a new parent, Describe the product, beside
the plan. Finding records leaves Knowledge for the top. Six of today's capabilities are split along their jobs,
and no capability or contract is retired.

## The rule set

Start from one question: what does The library need in order to work? Then cut by four rules:

1. **The 100% rule.** A parent's children together cover all of its job.
2. **MECE.** Children do not overlap.
3. **A node names a job,** as verb and noun, never a data store or a team.
4. **Stop splitting** when a leaf can be built and tested on its own.

These are the voice session's reading of the call, not the owner's words. Kept from the standing rules, since they
hold for any tree: no import cycle among siblings at any level (ADR-1399 D4); every capability passes ADR-1242's
three tests; inside a story, dependency between capabilities is fine (ADR-1403 D1). Not followed: ADR-1403 D2's
domain-first nesting, which is the comparison asked for.

## The tree

The library's job: keep a project's plan, its work and what it learned as records its agents and its owner can
read and write. That needs eight jobs.

| Job | Its parts | Made from today's |
|---|---|---|
| **Keep records** | Store and revert records; Check records | 36 Storage, 2 The store, 3 Record rules |
| **Reach a project's library** | Open a project; Cache records locally; Back up and restore a project; Connect to a server; Fence outside writers | 34 Projects, 1 Opening a project (split three ways), 28 Shared library (split two ways) |
| **Describe the product** (new) | Shape the plan; Record health | 4 The plan, 5 Health record |
| **Coordinate the work** | Carry increments to landing; Hold and release work; Ask and tell the owner | 32 Work, 10 Arcs and increments (split two ways), 12 Owner's inbox |
| **Keep what was learned** | Write notes; Record decisions; Tend the library › Run curation rounds | 33 Knowledge, 6 Notes, 31 Decisions, 35 The librarian, 26 Rounds |
| **Find records** (new) | Rank records by meaning and words; Answer fixed questions | 14 Search, the word-likeness engine from 6, the saved queries' engine from 7 and 27 |
| **Serve callers** | Expose one API; Run the library's commands | 7 Front door, 17 Commands, 27's command face |
| **Define the command shape** | (one leaf) | 16 Commands protocol |

Each node's `why` in [tree.json](tree.json) says what it holds and what it was made from.

**Where the cuts differ from today's.**

- **Find records goes to the top.** Ranked search ranks stories, capabilities, contracts, arcs and increments
  (14.8, 14.19), not only notes, and the fixed questions count and list every kind. Finding is a job over every
  record, so under the 100% rule it is not part of keeping knowledge.
- **Opening a project splits three ways.** The local record cache (1.31 to 1.33) and backup and restore (1.6 to 1.8,
  1.30, 1.34) are jobs of their own, each built and tested on its own today (`record-cache.ts`, `snapshot.ts`).
- **Shared library splits two ways.** Fencing an outside account to the kinds it is granted (28.16, 28.25 to
  28.30) is a different job from reaching the server.
- **Arcs and increments splits two ways.** Holding and releasing work (waits on increments, arcs, claims, events
  and the owner) is a job every increment uses, with its own files (`waits.ts`, `wait-writes.ts`, and `routing.ts`
  from 32).
- **Every name becomes a job.** "Storage", "Projects", "Knowledge", "Front door" and "Commands protocol" name a
  store, a folder or a layer; rule 3 renames all 21.

**Splits weighed and left, by the cycle rule.** The rules would split three more places, but each split makes a
sibling cycle in today's code, and rule 4 lets the leaf stop where it builds and tests on its own:

- Importing a plan (`plugin-plan.ts`) out of Shape the plan: `work-model.ts` calls it, and it calls the plan's
  links and numbers.
- Landing an increment's plan changes (`pending-changes.ts`, `plan-hold.ts`) out of Carry increments to landing:
  `plan-hold.ts` reads `WorkInFlight`, which calls pending changes.
- Inheriting from a factory (`factory.ts`, `switches.ts`) out of Open a project: both share the project-name rule
  in `names.ts`.

Define the command shape stays at the top for the same reason it does today (question_0532c9726e32): notes and
decisions declare their own verbs with it, so inside Serve callers it would close a loop.

## Where Health record lands, and why

**Inside Describe the product, beside Shape the plan.** Describing the product has two halves: what it should do
(stories, capabilities, contracts) and whether it does (health). Every health record is about a plan node, and a
plan that cannot say whether its promises hold does not cover its whole job (the 100% rule). Today it sits beside
the plan because its data has its own writers, test runs and CI: a reason about who owns the data. Rule 3 says a
node is never cut along a data store, so that reason does not count here.

**What it costs: the only cycle in the proposal.** Record health imports Coordinate the work (`Holds`, `ParkedOn`,
`WorkInFlight`, `beingDone`), and Coordinate the work imports the plan, so the two top-level jobs import each
other. The scorer's cycle gate fails on it. The functional reading of that cycle: `health-record.ts` does a work
job. When a verdict turns failing it parks a flake investigation (5.33), releases event waits (10.44, 10.45) and
says what is being done about each unhealthy capability (5.8, 5.9, 5.19, 5.26, 5.28). Reacting to a verdict is
coordinating work. Move those reactions to Coordinate the work, so health hands verdicts out and work picks them
up, and the cycle goes. [tree-after-move.json](tree-after-move.json) models that one move by dropping
`health-record.ts`'s imports from `work/`; the gate then passes. Today's tree has no cycle, because Health record
sits at the top beside both.

## The scorer's readings, beside today's

Read by `storytree code-measures tree story_754e87e7d531 [--tree …]` at origin/main 00ebfb8e. The library's part of
each output is in [scorecard-today.txt](scorecard-today.txt), [scorecard-proposal.txt](scorecard-proposal.txt) and
[scorecard-after-move.txt](scorecard-after-move.txt). The scorer reads today's code, so files the refactor would
create (new entry files) or split do not show yet. The tree was not tuned to any of these numbers.

| Reading | Today | Functional | Functional, health's reactions moved |
|---|---|---|---|
| Capabilities; at the top; deepest level | 21; 9; 3 | 28; 8; 3 | same |
| Cycle gate | pass | **fail**: Coordinate the work ↔ Describe the product | pass |
| Sibling import edges, depth 1 / 2 / 3 | 30 / 5 / 0 | 23 / 11 / 0 | 22 / 11 / 0 |
| Meet depth: imports meeting at the top / one / two / three levels down | 108 / 86 / 116 / 5 | 111 / 69 / 130 / 5 | 109 / 69 / 130 / 5 |
| Sibling imports landing on the sibling's entry | 82 of 120 (68.3%) | 94 of 134 (70.1%) | 93 of 132 (70.5%) |
| Co-change inside groups | 39.5% (random 95th percentile 21.3%) | 40.3% (19.5%) | 40.3% (19.5%) |
| Common reuse, mean over nodes | 0.58 | 0.53 | 0.52 |
| Consumer pairs using under a quarter of a dependency | 49 of 73 | 58 of 89 | 56 of 87 |
| Boundaries with imports; type names crossing them (summed) | 73; 438 | 89; 493 | 87; 491 |
| Nodes with an entry file | 13 of 21 | 27 of 28 | 27 of 28 |
| Top-level technical names | none | none | none |

**What they say.**

- **Grouping holds.** Files that land together still sit together: 40.3% of co-change falls inside a group,
  about today's, and both are twice what random groupings of the same sizes reach.
- **More boundaries, a little more spread.** Seven more capabilities make 16 more boundaries and 55 more type names
  crossing them, and slightly lower common reuse. That is the price of finer jobs: Hold and release work, the cache,
  backup and the fence are each read by a few callers for a few names.
- **Related code sits a little deeper.** 14 more imports meet two levels down (116 to 130) and 17 fewer one level
  down. Most of the difference is Coordinate the work and Reach a project's library gaining children.
- **Entries.** Slightly more sibling imports land on an entry. 27 of 28 nodes have an entry only because a
  one-file leaf counts its own file as its entry; the refactor would give each new folder an `index.ts`.
- **The scorer's leads** (guidance, not readings) are the front door changing with Reach a project's library (lift
  4.67) and with Coordinate the work (3.35), and Shape the plan with Coordinate the work (3.09). Today's tree has the
  same three under other names (7 with 34, 7 with 32, 32 with 4): a facade that composes every job changes with
  them, and functional cutting neither causes nor cures it.

## ADR-1242's three tests

One reason to change (D1), owns the records it writes (D2), contracts sized to a claim (D3). Capabilities kept whole
keep today's standing.

| New capability | D1 | D2 | D3 |
|---|---|---|---|
| Cache records locally | passes: a local copy of reads | passes: writes only its cache | passes: 3 contracts |
| Back up and restore a project | passes | passes: restore writes into an empty project only | passes: 5 contracts |
| Fence outside writers | passes: who may write what | passes | passes: 7 contracts |
| Hold and release work | passes: what holds an increment and what frees it | passes: wait fields on arcs and increments | passes: about 18 contracts |
| Describe the product, Find records, Serve callers (parents) | pass: hold no contracts of their own | pass | pass |
| Record health (inside Describe the product) | passes | **fails until its reactions move**: it writes increments and arcs (5.33) that Coordinate the work owns | passes |

## Refactor cost (estimated)

| Measure | Estimate |
|---|---|
| Capability records | 7 new (Describe the product, Find records, Serve callers, Cache records locally, Back up and restore a project, Fence outside writers, Hold and release work); none retired; all 21 renamed to a job (1 · Opening a project only lightly, to Open a project); 6 re-parented (4 and 5 into Describe the product, 14 and 27 into Find records, 7 and 17 into Serve callers) |
| Contracts rehomed (none retired) | about 42: 3 to Cache records locally (1.31 to 1.33); 5 to Back up and restore (1.6 to 1.8, 1.30, 1.34); 7 to Fence outside writers (28.16, 28.25 to 28.30); about 18 to Hold and release work (10.8, 10.32 to 10.34, 10.36 to 10.40, 10.44, 10.45, 10.48 to 10.53, 10.70); 2 to Rank records (6.10, 6.11); 3 to Store and revert records (7.2, 7.25, 7.27, the change feed); 2 to Ask and tell the owner (7.23, 7.31, FYIs); 2 to Answer fixed questions (7.29, 7.30, who links to or names a record). Confirm each when moving. The other contracts stay on their capability, which may be renamed or re-parented |
| Source files moved between folders | about 34 of 111. Contract 4.53 wants a folder with its own entry behind each child capability: `product/plan/`, `product/health/`, `find/rank/` (today's `knowledge/search/` and `similarity.ts`), `find/fixed/` (`data-questions.ts`), `project/cache/`, `project/backup/`, `project/fence/`, `work/holds/` (`waits.ts`, `wait-writes.ts`, `routing.ts`), `serve/api/`, `serve/commands/`. Today's `records/`, `knowledge/` and `work/in-flight/` stay |
| New files | about 10 entry files, one per new folder |
| Files split | 2: `api/library.ts` (its change feed, naming and FYI logic go to their jobs) and `health/health-record.ts` (its reactions to a verdict go to Coordinate the work, the move that closes the cycle) |
| Test files moved | about 36 of 95, with the source they drive |
| Public exports | 6 export paths repointed in `package.json` (`./verbs`, `./commands`, `./whole-words`, `./pr-cutover`, `./printable`, `./outside-writer`); no other package changes an import |

Mostly mechanical: renames, folder moves and contract homes. The two real code changes are the two splits; the
health one is required, because without it the tree breaks the no-cycle rule.

## How it was read

- Today's tree: `storytree map --select story:story_754e87e7d531 --kind capability --show --json`, then each
  capability's files and contracts with `map --select cap:<id> --kind file,contract --down 1 --show --json`, and
  each capability's parent from the library, at origin/main 00ebfb8e: 21 capabilities, 111 owned source files,
  445 contracts.
- Imports: each source file's relative imports, read to place every file without a sibling cycle where the code
  allows one, and to find the splits that would make one.
- Contract homes: each contract's number found in its test titles, and the test file read for the source it
  drives.
- The scorer: `code-measures tree` on the plan, on `tree.json`, and on `tree-after-move.json` (the same tree with
  two `retargets` dropping `health-record.ts`'s imports from `work/`). The node fields `was` and `why` are notes
  for the reader; the scorer ignores them.
