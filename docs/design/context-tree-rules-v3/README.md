# Context's capability tree as rules v3 cuts it, for the owner's look

**Open [tree.svg](tree.svg)** in a browser (a PNG of it is linked from the pull request): Context today, Context as
rules v3 would cut it, and the library as built on main by the same rules, side by side. The tree file is
[tree.json](tree.json); each node's `was` names today's capabilities it is made from, `rule` the rule that placed it,
and `why` what it holds.

Made for increment_b3ffe111981a on arc_2e5c2f6b7bc3, from the owner's answer to question_245f9e77ccb5 (option D, look
first). A drawing only: no capability, contract or edge in the plan changed, no code moved, the story-author role
unchanged. Whether rules v3 reaches every story or stays with the library is a new question on the arc, asked with
this drawing and the built library tree in front of him.

**In short.** 6 capabilities, 4 at the top (today 5, all at the top). The structure is the one all three v3 runs gave
in the study ([../../research/capability-tree-rules/](../../research/capability-tree-rules/), research_83254ea9597c,
`runs/ctx-v3-*.json`); the names are picked from the three runs' wordings, which differed. It passes the no-cycle
rule, which today's tree fails. Three of its placements are worth his judgment (below).

## The tree

| Node | Placed by | Made from today's |
|---|---|---|
| Offer the front door (`index.ts` only) | R2: the package's entry is the door's own file | 2 Settings (the entry file) |
| · Show the settings view (`view/`) | R2: a views folder is a surface | 2 Settings (the view files) |
| Keep settings (`settings/`) | R1, R5 | 2 Settings |
| · Find the project (`routing/`, `project-choice.ts` with it) | R5, then R6a nests it | 1 Project routing, and `project-choice.ts`, today an exception in 2 |
| Name the calling session (`caller/`) | R1, R5 | 3 The caller, unchanged |
| Sign in users (`identity/` whole) | R1, R5 | 5 Portable user identity and 6 Social sign-in and session, merged |

## Three placements worth his judgment

**a. Routing goes inside settings, by size.** Settings and routing import each other (routing reads where the library
is; settings reads storytree's home folder), and neither call writes anything, so there is no reaction to move. R6a
then nests the smaller inside the larger: routing (about 710 lines) inside settings (about 950). That breaks today's
cycle, but by line count, not by job. "Find the project" reads as its own job of the story, and the front door
exports 42 of routing's 50 names, a bigger share than of settings' (49 of 81). An agent reading by job alone might keep
them siblings and accept the loop. The rules choose the gate over the reading.

**b. Two capabilities become one.** Today's 5 (the server side: `service`, `store`, `http`) and 6 (the client side:
signing in from the desktop, the session file, the command) share a folder and import nothing of each other. R5 keeps
a folder whole, so they merge into "Sign in users". Today's split follows the code's two halves; the rules follow its
folder. Moving one half to its own folder would give two capabilities again.

**c. The sign-in command stays with sign-in.** `identity/command.ts` and `verbs.ts` are command-line handlers, the
kind of file R2 calls interface. Being single files in a job's folder, R5 keeps them there, so the door holds only the
entry and the settings view. The study named this one as disputable.

## The scorer's readings

`storytree code-measures tree story_6def59292b78` (today, [scorecard-today.txt](scorecard-today.txt)) and with
`--tree docs/design/context-tree-rules-v3/tree.json` ([scorecard.txt](scorecard.txt)), read at origin/main 914aac76.

| Reading | Today | Rules v3 |
|---|---|---|
| Capabilities; at the top; deepest level | 5; 5; 1 | 6; 4; 2 |
| Cycle gate | **fail**: Settings ↔ Project routing | pass |
| Sibling import edges, depth 1 / 2 | 2 / – | 1 / 0 |
| Meet depth: imports meeting at the top / one / two levels down | 6 / 47 / – | 13 / 30 / 10 |
| Sibling imports landing on the sibling's entry | 5 of 6 (83%) | 1 of 13 (8%) |
| Co-change inside groups (random 95th percentile) | 66.7% (50%) | 45.8% (54.2%) |
| Top-level technical names | none | none |

**What they say.**

- **The cycle is gone**, by nesting routing inside settings (a).
- **Fewer imports go through an entry.** Settings has no entry file of its own (users import `settings.ts`,
  `parts.ts`, `bridge.ts` and the rest directly), and today the package's `index.ts` stood in for one. Moved to the
  door, `index.ts` and the view now reach into settings file by file. The scorer, finding none, names routing's
  `index.ts` as Keep settings' entry. An entry file for `settings/` would fix the reading; it is a code change, not
  drawn here.
- **Co-change says little.** Context has almost no co-change history (no pair at support 5), so both readings sit
  inside what random groupings of the same sizes give.

## How it was read

- The structure and file lists: `runs/ctx-v3-1.json` in the study, the same partition as runs 2 and 3.
- Today's tree: `storytree map --select story:story_6def59292b78 --kind capability --show --json` and the
  `capability.json` files under `packages/project-and-caller/src`.
- Imports: every source file's relative imports (test helpers in `testing/` left out), read for the cycle and the
  identity split.
- The library's built tree: main's plan at 914aac76 (`storytree code-measures tree story_754e87e7d531`: 23
  capabilities, 8 at the top, cycle gate passing), drawn with main's numbers and titles.

In the evidence bucket for #1538, linked from the pull request body (ADR-1234; deleted after 90 days or when its arc closes): `1538/context-tree-rules-v3.png`.
