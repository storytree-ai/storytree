# Written capability-tree rules give independent agents the same tree, after two tightenings

Research record (research_83254ea9597c in the library) for increment_932b95017605 on arc_2e5c2f6b7bc3 (ADR-1464 D2), designed in [00-design.md](00-design.md)
(committed before any run) by "Designing a research study". 2026-12-04.

**In short.** Three independent agents given only the written rules agreed on the library's tree 0.91 of the time with
version 1 (same-parent share), and on Context's 0.92. Reading where they disagreed found six ambiguous rules. After two
rounds of tightening, version 3 gave **identical structures in all three runs on both stories (1.00)**, and the three
library runs each matched the second drawing exactly (1.00). Names still differ: about half the capabilities get the
same title in all three runs. The rules are [rules-v3.md](rules-v3.md).

## Question and setup

Do independent agents, given only the written rules (the second drawing's four rules plus tie-breaks for J1 to J6, J8
and naming), cut a story into trees that agree, and does tightening the rules where they disagree lower the variance?

- **Cases.** The library (`packages/library`, 111 files), for which the drawing is the reference; Context
  (`packages/project-and-caller`, 33 files), chosen as a mid-sized package with distinct jobs, an interface and helpers,
  no proposed tree to leak, and almost no co-change history.
- **Bench.** Each run a headless `claude -p` session on Sonnet (claude-sonnet-5-5), in its own folder outside the
  repository holding the source, a mechanical digest (exports, imports, users per file), a co-change table and the file
  list. Read, Glob and Grep only, allowed only in that folder; no MCP server, no Bash, no project guidance. The
  reader's logs show no run read anything outside its own folder (`runs/reading.txt`; its "outside" counts for
  lib-v1-3 and ctx-v1-1 are their own folder at its first path, before the bench moved, below).
- **Arms.** rules-v1, rules-v2 and rules-v3, three runs a story each; a confirmation run (rules-v1 plus the drawing);
  a floor run (no rules).
- **Measure.** Same-parent share: each capability matched to the other tree's by file overlap (Jaccard at least 0.5),
  counted when its parent matches too, averaged both ways and over the three pairs. Top-level and leaf adjusted Rand
  index beside it. Mechanical, fixed before the runs (`tools/score.mjs.txt`).

## Results

| Story | v1 | v2 | v3 | Bar |
|---|---|---|---|---|
| Library, between runs (mean of 3 pairs) | 0.911 | 0.838 | **1.000** | MET at every version (at least 0.75) |
| Library, against the drawing (mean of 3 runs) | 0.912 | 0.920 | **1.000** | MET |
| Context, between runs | 0.917 | 1.000 | **1.000** | MET |
| Leaf ARI, Context (pairs) | 0.66, 0.73, 0.92 | 1, 1, 1 | 1, 1, 1 | reported |

- **Confirmation:** the run handed the drawing under v1 scored 0.911 against it: above the 0.90 bar, so the bench reads
  what it claims. The one thing it changed was itself a v1 ambiguity: it ungrouped plan and health, finding no reaction
  to move.
- **Floor:** with no rules, 0.564 against the drawing (25 capabilities, one file left unplaced). The folders alone carry
  an agent about half-way; the rules carry the rest.
- **Tightening, by the bar written first (v1 against v2):** HOLD. Context rose 0.083 (to its ceiling, short of the 0.10
  the bar asks), and the library fell 0.073 (more than the 0.05 allowed, less than the 0.10 that would be HARM): v2's new
  sub-rule for two parts importing each other (R6a) was read by one run as covering a whole group. **v3 is a departure**
  from the design (one more round, named before its runs in commit ca92a342): it brought both stories to 1.000.
- **Names:** identical in all three runs for 8 of 21 library capabilities at v1, 10 of 22 at v3, and 2 of 6 in Context.
  "Offer the front door", "Expose the API", "Run the commands", "Store and revert records" and "Define the verb shape"
  recur; parents vary most ("Keep knowledge", "Keep notes and decisions"). The naming rule fixes the form, not the words.
- **Reading:** library runs mostly read only the digest and the file list (none opened co-change in 6 of 9 rules runs,
  and source in 7 of 9); Context runs read the co-change table and grepped the source. The digest, not the source, is
  what the agents cut from.

## Which rules were ambiguous, and how they were tightened

| # | Where runs disagreed | Ambiguous rule | Tightened (version) |
|---|---|---|---|
| 1 | Plan and health grouped (1 of 3) or each at the top (2 of 3) | R4b against R6: the grouping closes a loop with the work, and runs found no reaction to move | R6 names what reacts (calling another part's create, edit, close or release functions, or its routing), keeps an R4 grouping and breaks the loop by the move (v2); then says to open the source of every import in the loop, both ways, since a list of imports does not show calls, and that a verdict-recording part importing another part's writes is reacting (v3) |
| 2 | The package entry file as its own child, inside "Expose the API", or the door's own file | R2 did not say where the entry goes | The entry is an own file of "Offer the front door" itself (v2) |
| 3 | The job taken out of the API as an own file of Keep records, or its own child | R2b said "inside" | Its own child capability, one file (v2) |
| 4 | Context's settings and routing merged, settings inside routing, or routing inside settings | No rule for two parts importing each other with nothing to move | R6a: nest, never merge; the part whose only users are the other goes inside it, else the smaller inside the larger (v2); limited to two single parts, never a group R4 made (v3) |
| 5 | A view file in a job's folder put in the interface, or left with its folder | R2 (views are interface) against R5 (keep folders whole) | The interface is decided by folders; a single file in a job's folder stays there (v2) |
| 6 | "Tend the catalogue" copied as a name in 4 runs | R8's examples read as names | Examples show the form only; nouns come from the story's code (v2) |

## The tree the tightened rules give for the library

Structurally the second drawing, exactly, in all three v3 runs: 23 capabilities, 8 at the top (Keep records with Store
and revert, Check, Answer fixed questions; the map with the plan and contract health; Coordinate the work with its
two children; Keep the memory graph with notes, decisions and ranking; Tend the library with its rounds; Host project
libraries with Open a project and Reach a shared server; Offer the front door, holding `index.ts`, with the API and the
commands; Define the command shape). Its file lists are `runs/lib-v3-1.json` (or the drawing's `tree.json`, which is
the same partition); the titles are the drawing's with the owner's placements of 2026-12-04 (ADR-1464 D1), since the
runs' own names vary. The reshape builds to that. One v3 run of three listed health's reactions as the move the map
needs; the other two grouped the map without listing it, so the move comes from R6's text, not from the runs.

Context under v3: Offer the front door (`index.ts`) with Show the settings view; Keep settings, with Find the project
inside it; Name the calling session; Sign in users (identity whole, its command and verbs files with it).

## Caveats

- **The rules were fitted by a lane that had read the drawing.** Their examples name none of its parts except "Offer
  the front door", but the tie-breaks were written from its judgment calls, so the library's 1.00 against the drawing
  is partly by construction. Low variance between agents is the objective, and that the agents do not get from the
  drawing. Context, which no one had drawn, is the fairer test of the rules, and it agrees fully too.
- **Three runs a version show a break, not a rate.** Two stories are two cases; a third story would test generalising
  more than more runs.
- **One model.** Every run is Sonnet; agreement between independent agents of other models is untested.
- **The digest shapes the answer.** Most runs cut from the digest without opening the source; v3 tells them to open the
  source for loops. A different digest (or none) could change the result.
- **Agreement is not correctness.** Context's identical trees are consistent, not judged good: for example, the rules
  move the sign-in command files out of the interface into identity (folder rule), which a reader could dispute.
- **Not blind.** The scorer is mechanical and fixed before the runs, but the ambiguity diagnosis was done by the lane.
- **Departures.** (1) Six of the eight first-round runs could not read their bench (the model mistyped the scratchpad's
  odd path, and the allow rule denied it); the bench moved to a plain path (`~/capbench/<run>`), the folder's path was
  put in the task text, and those six were rerun; four of their failed logs are kept and counted in the cost; the confirm and floor runs' failed logs were overwritten by their reruns (about 12,000 tokens uncounted).
  (2) The v3 round. (3) Commit 1371b118's design was amended once before any run, to keep the scripts as `.txt`.
- **The rules note is not in the library yet.** The cloud container's library role refuses a new process note (row-level security on `record_event`); this record (research_83254ea9597c) and the question (question_245f9e77ccb5) went in. The note's text is [rules-v3.md](rules-v3.md), for a session on the box to file as the process note "Cutting a story into a capability tree", linked to ADR-1464 and this record.

## Cost

About 0.59 million tokens of input, cache creation and output across 24 logged runs (20 scored, 4 failed first attempts kept; 2 more failed attempts' logs overwritten),
with about 0.60 million cache reads beside it, against a 1.5 million cap. All runs on Sonnet. Per run in
`runs/reading.txt`.

## Recommendation

Take rules v3 as the library's rules (ADR-1464 D2) and build the reshape to the drawing's tree, which they reproduce.
Ask the owner whether the rules reach beyond the library: on Context they gave one tree in every run, which argues
yes, with the caveat that agreement there is untested against anyone's judgment of the tree.
