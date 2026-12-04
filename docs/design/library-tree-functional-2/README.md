# A second proposal of the library's capability graph, from the owner's call of 2026-12-04

> **This whole thing was spitballing.** Mick and his voice assistant talked it through on 2026-12-04, and he asked
> for this note: "make sure we add a note that this whole thing was just you and me spitballing ... the session
> manager has authority over what pushback and what open questions to ask out of this ... and so I can eyeball
> another look of what this should look like" (voice.note_561a0d0deb42). None of it is settled. Each placement from
> the call is a candidate, tested below against the rules and the code, and pushed back on where it fails.

**Open [tree.svg](tree.svg)** in a browser (a PNG of it is linked from the pull request): today's tree, the first proposal
(PR #1408, [../library-tree-functional/](../library-tree-functional/)) and this one side by side, each part saying
which of today's capabilities it is made from. The tree file is [tree.json](tree.json); each node's `rule` says which
rule placed it and its `why` says what it holds.

Made for increment_25b8bf03780f on arc_ae8046c94d39, for question_82d4f6d37b58 (which rule set capability graphs
follow). A proposal only: no capability, contract or edge in the plan changed, nothing is pending, no code moved.

**In short.** 23 capabilities, 8 at the top (today 21 and 9, the first proposal 28 and 8). The map holds the plan
and contract health; the librarian leaves the memory graph for the top, which today's code needs (below); one front
door holds the API and the commands and nothing else. Two of his placements are pushed back: connecting stays out of
the door (it does real work, and the door's API already offers it as a thin wrapper), and "the memory graph" is used
as a name with a verb in front of it. It passes the no-cycle rule only if health's reactions to a verdict move into
Coordinate the work, as he proposed.

## (i) Why the library was not cut functionally in the first place

It was never asked to be. The first re-cut nested capabilities by the code's own folders: a child capability only
where a folder with its own entry stands behind its parent (ADR-1377). Then the tree was graded on co-change, with no
import cycle among siblings (ADR-1399, D4). Then, finding that tree messy and flat, he picked domain-first nesting on
2026-11-26 (ADR-1403 D2, question_6bc911dd9cd9): group by who owns and changes the data. Each step answered the
complaint about the step before; none started from "what does the library need in order to work". So Health record
sits beside the plan today because its data has its own writers (test runs and CI), a data reason, not a job reason.

## (ii) The rules, and how much they leave to judgment

The anchor, from his notes, refined by the session manager:

1. **Start from what the library needs in order to work** and split down to its contracts. Every parent passes
   functional decomposition's four checks: its children cover all of its job, they do not overlap, each node names a
   job as a verb and a noun, and splitting stops when a leaf builds and tests on its own.
2. **Interfaces are only interfaces.** The front door offers the library's commands and reads and owns no job behind
   them.
3. **Shared use splits out, to the lowest parent its users share**, not to the top by default (his correction,
   voice.note_f0934164287f). A part only one other part uses goes inside that part.
4. **Co-change breaks ties** between placements that both pass 1 to 3.

Standing for any tree: no import cycle among siblings (ADR-1399 D4); ADR-1242's three tests; one package per story
(ADR-0649).

**Where rules conflict.** Rule 2 outranks rule 3 in four places: Host project libraries, Answer fixed questions,
connecting, and the jobs inside `api/library.ts` are each used only by the door, so rule 3 would put them inside it,
and rule 2 forbids that. Each then goes to the lowest place outside the door.

**Which rule placed each node.**

| Node | Placed by | Made from today's |
|---|---|---|
| Keep records | 3: every other top-level part uses it, so the story is the lowest shared parent | 36 Storage |
| · Store and revert records | 1, 4 | 2 The store |
| · Check records | 1, 4 | 3 Record rules |
| · Answer fixed questions | 2, then judgment (J3) | 27 Saved queries, with the engine (`api/data-questions.ts`) that sits in 7 today |
| Keep the map | 1: his "the map", a parent of what the product should do and whether it does | new parent |
| · Shape the plan | 1, 4 | 4 The plan |
| · Record contract health | 1, and the cycle rule once its reactions move | 5 Health record |
| Coordinate the work | 1 | 32 Work, plus health's reactions |
| · Carry arcs and increments | 1, 4 (J5) | 10 Arcs and increments |
| · Ask and tell the owner | 1, 4 | 12 Owner's inbox |
| Keep the memory graph | 1 | 33 Knowledge |
| · Write notes | 1, 4 | 6 Notes |
| · Record decisions | 1, 4 | 31 Decisions |
| · Rank records by meaning and words | 3 (J4) | 14 Search |
| Tend the library | the cycle rule, then 3 | 35 The librarian |
| · Run curation rounds | 3: its only user is the librarian | 26 Rounds |
| Host project libraries | 2 over 3, then 1 (J1) | 34 Projects |
| · Open a project | 4 (J2) | 1 Opening a project |
| · Reach a shared server | 4 (J2) | 28 Shared library |
| Offer the front door | 2 | new parent |
| · Expose the API | 2 | 7 Front door, without its jobs |
| · Run the library's commands | 2 | 17 Commands |
| Define the command shape | 3, and the cycle rule | 16 Commands protocol |

**Where two placements both passed and judgment chose.** The scorer's co-change reading was run on each
alternative (rule 4). Most come out level, so rule 4 broke almost none of these ties.

| | Choice | Alternative that also passes | Co-change inside groups, chosen / alternative | Why chosen |
|---|---|---|---|---|
| J1 | Host's parts grouped under one top-level parent | each part on its own at the top (rule 3 alone puts them there) | n/a: same groups | rule 1's naming and coverage checks read better with one job, "host a project's library" |
| J2 | cache and backup stay in Open a project; the fence stays in Reach a shared server | each its own leaf, as in the first proposal (3 more capabilities) | 35.5% / 35.5% | rule 4 read as "stop where a leaf builds and tests alone": today's 1 and 28 already do |
| J3 | Answer fixed questions under Keep records | on its own at the top | 35.5% / 35.4% | it reads only Keep records' entry, nothing else |
| J4 | Rank records inside the memory graph | at the top, as the first proposal's Find records | 35.5% / 34.4% | the only part where co-change decided. Rule 3 is ambiguous here: its users are Write notes and, through the memory graph's entry, Open a project. Counting a use through a parent's entry as a use of the parent keeps it inside |
| J5 | Carry arcs and increments kept whole | its waits split out as Hold and release work | 35.5% / 35.5% | rule 4, as J2 |
| J6 | `work/routing.ts` stays a file of Coordinate the work | its own capability, since three parts use it (rule 3 read strictly) | n/a | it is 36 lines; a capability is sized to a claim (ADR-1242 D3) |
| J7 | names: every title is a verb and a noun | many other wordings | n/a | the rules check that a name is a job, not which words |
| J8 | health's reactions go to Coordinate the work's own files | into Carry arcs and increments | not modelled | left to the refactor |

So of 23 nodes, 7 were placed by choosing between two placements that both pass (J1 to J6, J8), and every name
is a choice (J7). Co-change decided only J4; for the rest it came out level or did not apply. That is how much the
rules leave open: they **check** a tree more than they **pick** one. Rules 2 and 3 are what made most placements
follow from the code: 15 of today's 21 capabilities keep their parent.

## (iii) His placements from the call, a to f

**a. The map at the top, health inside it, its reactions into the work. Taken, with one rename.** Rule 1 makes the
map a parent with two children, Shape the plan and Record contract health: a parent that held the plan's own code with
health as its only child would fail the check that a parent's children cover its whole job. So structurally this is
the first proposal's "Describe the product" with his name. "The map" is written "Keep the map" to pass the
verb-and-noun check. Health records a verdict per contract; capability and story health stay readings rolled up on
top (`health-reading.ts` already does this). Moving its reactions is a code move, not a relabel: `health-record.ts`
today parks a flake investigation, releases event waits and records "what is being done" by calling the work's
editors (`createArc`, `addIncrement`, `editIncrement`, `releaseOnVerdict`), and it imports the work's types and
`routing.ts`. Without the move the map and the work import each other and the cycle gate fails (graded below).

**b. One front door, interface only. Taken; agent tools pushed back.** The door's children are the library's own two
surfaces: Expose the API (`src/api`) and Run the library's commands (`src/commands`). The agent tools cannot be a
third child: they are `packages/mcp-server`, and the command line is `packages/cli`, other stories that call this
one (ADR-0649). They do call each other: `packages/cli/src/door.ts` imports `servedTools` from
`@storytree/mcp-server`. That edge is between those two stories, outside this tree. Inside the door there is exactly
one edge: the commands call the API (`commands/data/commands.ts` imports `api/index.ts`); the API never calls the
commands. Commands protocol stays at the top, and for a stronger reason than in question_0532c9726e32. Its users are
the commands, notes and decisions in the memory graph, the owner's FYIs in the work, and `where.ts` in Reach a
shared server. The door imports the memory graph and the work, so inside the door it would close two loops.

**c. Only connecting sits with the front door. Pushed back: connecting stays outside the door.** The door's API
already offers connecting: `api/library.ts` has its own `connect()`, a thin handle that forwards each call to the
project code. What sits behind it, `connect()` in `project/open/storytree.ts`, picks the server, creates and sets up
a project's database, drops one, and wires every part into one project handle. That is a job, so rule 2 keeps it
out of the door. Drawing it his way was graded as an alternative. It passes the cycle gate and leaves co-change level
(35.4%), but it splits the library's most co-changing pair across the top: opening a project and its database
change together at lift 6.1. It also makes 17 more imports meet only at the top (126 against 109), and needs a split
of `storytree.ts` plus one more capability. Caching, backup and the fence stay outside, as he said. By rule 3 their
only user is opening a project, so they stay inside today's 1 and 28 (J2). The whole of today's 34 Projects becomes
**Host project libraries** at the top: its only user is the door, which rule 2 closes to it. His assistant's
suggestion, Keep records, fails for half of it. Opening a project imports the map, the work and the memory graph, and the
cache imports the memory graph; all three import Keep records, so that is a cycle. Backup and the server could go there; splitting
Host that way passes, with co-change the same, and it was left as the less readable cut. The full scorecard is [scorecard.txt](scorecard.txt).

**d. "Keep what was learned" renamed "the memory graph". Taken as "Keep the memory graph".** Two notes. A bare "the
memory graph" names a store, which rule 1's naming check rules out, so a verb goes in front. And the word "memory"
was taken out of the library's data model on 2026-09-27 (ADR-0650: no memory type; "memories" are Claude Code's
own). As the name of a part, not a record type, it does not undo that, but it is close. ADR-1422 already calls the
library "the knowledge graph's core", and there is a story named Knowledge graph, so "Keep the knowledge" may read
more plainly. It is his name to choose.

**e. The librarian as its own capability, outside the memory graph. Taken, and today's code needs it.** Since
2026-12-04 (bfa27082, linking an arc or increment to a research record, 35.14), `knowledge/librarian/notes.ts`
imports the work's types. The work already imports the memory graph (`owner-questions.ts`, `work-in-flight.ts`), so
with the librarian inside Knowledge, **today's tree fails the cycle gate** (Knowledge ↔ Work), and so does the first
proposal. At the top, the librarian imports the memory graph, the work and Keep records, and nothing in the library
imports it, so no cycle. Rounds goes with it (its only user). On the session manager's worry that this spreads:
splitting a part out because it writes into the work would reach every part that calls the work's editors. Those are
the door (an interface), opening a project (it wires parts and declares their tables, already at the top), health
(its reactions move into the work, a) and the librarian. Nothing else, so it does not spread. What it costs: the
librarian and notes change together (lift 3.27), and taking it out of the memory graph drops co-change inside groups
from 40.6% to 35.5%. That is the biggest single cost in this tree, paid for the cycle rule.

**f. Keep records placed by rule 3, not at the top by default. Taken; it lands at the top anyway.** Every other
top-level part imports it (the map, the work, the memory graph, the librarian, Host, the door, and the command
shape), so the lowest parent they share is the story itself.

**A correction to the first proposal.** It said Record health fails ADR-1242 D2 (owns its records) until its
reactions move. D2 is about owning the commands that change a record. Health and the librarian both write arcs and
increments only by calling the work's own commands, so both pass D2. What forces health's move is the cycle rule
alone.

## (iv) The scorer's readings

Read by `storytree code-measures tree story_754e87e7d531 [--tree …]` at origin/main 83887f02. Today's and the first
proposal's were re-read at the same commit, so they differ slightly from PR #1408's (read at 00ebfb8e). This tree's
grading is `storytree code-measures tree story_754e87e7d531 --tree docs/design/library-tree-functional-2/tree.json`.
`tree.json` includes two `retargets` that model health's reactions leaving `health-record.ts` (its imports of
`work/index.ts` and `work/routing.ts` dropped). The scorer reads today's code, so files the refactor would create
do not show. Not tuned to any number: the alternatives above were graded only to report the ties.

| Reading | Today | First proposal | This proposal | This, without health's move |
|---|---|---|---|---|
| Capabilities; at the top; deepest level | 21; 9; 3 | 28; 8; 3 | 23; 8; 2 | same |
| Cycle gate | **fail**: Knowledge ↔ Work (the librarian, since 2026-12-04) | **fail**: Describe the product, Coordinate the work, Keep what was learned | pass | **fail**: Coordinate the work ↔ Keep the map |
| Sibling import edges, depth 1 / 2 / 3 | 31 / 5 / 0 | 24 / 11 / 0 | 22 / 7 / – | 23 / 7 / – |
| Meet depth: imports meeting at the top / one / two / three levels down | 110 / 86 / 116 / 5 | 113 / 69 / 130 / 5 | 109 / 78 / 128 / 0 | 111 / 78 / 128 / 0 |
| Sibling imports landing on the sibling's entry | 85 of 122 (69.7%) | 97 of 136 (71.3%) | 97 of 124 (78.2%) | 98 of 126 (77.8%) |
| Co-change inside groups (random 95th percentile) | 38.6% (21.2%) | 39.4% (19.2%) | 35.5% (18.5%) | 35.5% (18.5%) |
| Common reuse, mean over nodes | 0.58 | 0.53 | 0.56 | 0.57 |
| Consumer pairs using under a quarter of a dependency | 50 of 74 | 60 of 91 | 52 of 78 | 53 of 79 |
| Boundaries with imports; type names crossing them (summed) | 74; 438 | 91; 493 | 78; 470 | 79; 472 |
| Top-level technical names | none | none | none | none |

**What they say.**

- **It is the only one of the three that passes the cycle gate**, and only with health's reactions moved.
- **Grouping drops 3 points** (38.6% to 35.5%), still about twice random. Almost all of it is the librarian leaving
  the memory graph (e), which the cycle rule forces.
- **Fewer boundaries than the first proposal, a few more than today:** 78 against 74 and 91, because it splits
  only where a rule makes it.
- **More sibling imports go through an entry** (78%, against 70% and 71%), mostly because the door's two surfaces
  and the map's two halves each have one.
- **The scorer's leads** (guidance, not readings). The front door changes with Host project libraries (lift 4.78)
  and with Coordinate the work (2.97); the librarian with Write notes (3.27); Shape the plan with Coordinate the work
  (2.74). The door's leads are today's "7 with 34" and "7 with 32" under new names: a facade that exposes every job
  changes with them, and no cut cures that.

## (v) Capability count

**23**, against today's **21** and the first proposal's **28**. He said earlier that "this many capabilities feels
wrong". The two new ones are both parents his call asked for: Keep the map and Offer the front door. Rule 4, read
as "stop splitting where a leaf builds and tests on its own", is what keeps the count down. The first proposal's five
extra leaves (cache, backup, fence, hold and release, connect) all build and test on their own, but so do the
capabilities they were split from. Putting all five back (J2, J5 and his connect child) gives 28 again, with co-change level.

## (vi) Refactor cost (estimated)

| Measure | Estimate |
|---|---|
| Capability records | 2 new (Keep the map, Offer the front door); none retired; all 21 renamed to a job; 6 re-parented (4 and 5 into the map; 35 to the top; 27 from Commands to Keep records; 7 and 17 into the door) |
| Contracts rehomed (none retired) | about 14. 7 from health to Coordinate the work: 5.13, 5.19, 5.23, 5.26, 5.28 (what is being done about a capability), 5.33, 5.34 (flake investigations). 3 from the front door to Store and revert records: 7.2, 7.25, 7.27 (the change feed). 2 to Ask and tell the owner: 7.23, 7.31 (FYIs). 2 to Answer fixed questions: 7.29, 7.30 (who names or links to a record). Confirm each when moving; the rest stay on their capability |
| Source files moved between folders | about 32 of 111: `plan/` and `health/` under `map/` (14); `knowledge/librarian/` to `librarian/` (9); `api/` and `commands/` under `door/` (8); `api/data-questions.ts` under `records/` (1). Contract 4.53 wants a folder with its own entry behind each child capability. `records/`, `work/`, `knowledge/` and `project/` stay where they are |
| New files | about 4: entries for `map/`, `door/` and the fixed questions, and the file in `work/` that takes health's reactions |
| Files split | 2: `health/health-record.ts` (its reactions go to the work, the move the cycle rule needs) and `api/library.ts` (its change feed, FYI and naming logic go to their jobs, the move rule 2 needs) |
| Test files moved | about 28 of 95, with the source they drive |
| Other packages | export paths in `package.json` repointed for `./verbs`, `./commands`, `./librarian`, `./pr-cutover`, `./printable`; no other package changes an import |

Less than the first proposal (about 34 files, 42 contracts, 7 new capabilities): it keeps `project/` and `work/`
whole. The two real code changes are the two splits, and the health one is needed whichever tree is chosen once
health moves inside the map. One part of this is needed even if he keeps today's tree: today's tree fails the cycle
gate on the librarian. That is parked on its own, as a defect, on the arc whose change caused it.

## How it was read

- Today's tree and files: `storytree map --select story:story_754e87e7d531 --kind capability --show --json` and the
  first proposal's file lists, checked against `packages/library/src` at 83887f02 (111 source files, test helpers
  left out, all placed).
- Imports: every source file's relative imports (317), read to find each part's users for rule 3 and each placement
  that closes a cycle.
- The scorer on the plan, on the first proposal's `tree.json`, on this `tree.json`, and on alternatives built the same
  way for J2 to J5, his connecting-in-the-door placement (c), the librarian kept inside the memory graph (e), and this
  tree without health's move (a). The node fields `was`, `rule` and `why` are for the reader; the scorer ignores them.

In the evidence bucket for #1434, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1434/library-tree-second-proposal.png`.
