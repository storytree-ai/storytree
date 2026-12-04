# Study design: do written capability-tree rules give independent agents low-variance trees?

Written 2026-12-04, before any run, for increment_932b95017605 on arc_2e5c2f6b7bc3 (ADR-1464 D2), by "Designing a
research study" (process_d27e0ea41b75). Anything changed after the first run is named in the record as a departure.

## Question and variable

The owner's objective: low variance between independent agents cutting a story into a capability tree, not identical
trees. The question: given only the written rules (the second drawing's four rules plus tie-breaks for J1 to J6, J8 and
naming), do three independent agents land on trees that agree, and does tightening the rules where they disagree lower
the variance? The variable is the rules text: v1 (rules-v1.md, written before any run, also the library note) and v2
(v1 tightened where the v1 runs disagree, written after reading them; that is the study's purpose, not a departure).

Earlier work reused: the second drawing (docs/design/library-tree-functional-2, research_c87203cef2cd) as the library's
reference tree, with the owner's placements of 2026-12-04 (ADR-1464 D1), which change no file placement in its
tree.json. No earlier study measured agreement between independent agents on a tree.

## Cases

- **The library** (`packages/library`, 111 source files, tests and test helpers left out): the story the rules were
  written for, with a reference tree.
- **Context** (`packages/project-and-caller`, 33 source files): chosen because it is a mid-sized package with several
  distinct jobs (which project a folder is, settings, the calling session, sign-in), an interface (verbs, a command, an
  HTTP handler, a view) and helpers, so R2, R3 and R5 all have something to decide; it has no proposed tree, so nothing
  can leak a drawing; and it is unlike the library (no record kinds, almost no co-change history: 16 commits, 1 pair),
  so it shows whether the rules lean on co-change. Purposive, not sampled.

## The bench, and every route by which a drawing could reach an agent

Each run is a headless `claude -p` session on Sonnet (claude-sonnet-5-5) in its own copy of a bench folder outside the
repository (the session's scratchpad), with tools Read, Glob and Grep only, allowed only inside that folder
(`--permission-mode dontAsk --allowedTools "Read(./**)" …`), no MCP server (`--strict-mcp-config`), and only project
settings, of which the bench folder has none (`--setting-sources project`). A bench folder holds: the story's source
files copied at origin/main e581c85b (`src/`), `digest.md` (per file: lines, exported names, files it imports, files
importing it, other packages used, all mechanically extracted), `co-change.md` (file pairs changed together at least
three times with lift at least two, from that commit's git history) and `files.json`. The purpose line given for each
story is written plainly and names none of the drawing's parts.

| Route | Held out how |
|---|---|
| docs/design folders (both drawings, the earlier proposals) | not in the bench; Read outside the folder is denied, and the reader's log is audited for any path outside it |
| research records, decisions, the arc and question texts, voice notes | no MCP server and no storytree command; no Bash |
| PR texts and commit messages | no git, no Bash, no web tools |
| project guidance (CLAUDE.md, AGENTS.md, agent roles, skills) | cwd outside the repository and `--setting-sources project`; no CLAUDE.md loads |
| the live plan's capability names | not given: the bench holds code only. Today's folder names do show (they carry today's tree, not the drawing) and are equal in every arm |
| the rules' own examples | the rules' examples were rewritten to name no part of the drawing, except "Offer the front door" (R2), the interface parent's name, which a structural score does not see |

The folder names carry today's tree, which the drawing kept in much of its leaf level (15 of today's 21 capabilities
keep their parent). That route cannot be removed without removing the code's structure the rules are written over, so a
floor arm (below) measures how far folders alone carry an agent toward the drawing.

## Arms and runs

| Arm | What differs | Runs |
|---|---|---|
| rules-v1 | rules-v1.md in the prompt | 3 library, 3 Context |
| rules-v2 | rules-v2.md (v1 tightened) | 3 library, 3 Context |
| confirm | rules-v1 plus the drawing's tree (proposed-tree.json), told to return the tree the rules give, changing it only where it breaks a rule | 1 library |
| floor | no rules: "cut it into a capability tree, each capability naming a job" | 1 library |

Every arm has the same bench, task text, output shape, model and tools; only the rules section differs (and the
confirm arm's extra file).

## Measures

Each run returns a tree as JSON: nodes with id, parent, title and own files; moves (code it says must move to break a
loop); and the judgments it made. Scored mechanically by `tools/score.mjs.txt` (scripts are kept as .txt so the repository lints none of them), fixed before the runs:

- **Same-parent share** (the owner's measure, ADR-1464 D2). A node's file set is every file in its subtree. Each node in
  tree X is matched to the node in Y with the highest Jaccard overlap of file sets, if at least 0.5. A node counts as
  placed under the same parent when it is matched and either both are top-level or its parent's match in Y is its
  match's parent. The share is counted both ways and averaged. A story's agreement is the mean over its three run pairs.
- **Top-level and leaf adjusted Rand index** over files: whether two runs put the same files together at the top and
  in the same capability, corrected for chance. Reported beside the main measure.
- **Agreement with the drawing** (library only): the same-parent share of each run against the reference tree.
- **Reading**, from each run's log (never its account): which bench files it opened and searched, the count of tool
  calls, and any attempt at a path outside its folder.
- A file missing from a run's tree or placed twice is left out of that run's file sets (it lowers its scores); the count
  is reported.

## Bar, written before the runs

- **Low variance (per story, per rules version):** mean pairwise same-parent share at least 0.75 is MET, 0.50 to 0.75
  PARTIAL, under 0.50 NOT MET.
- **Tightening lowers variance:** HELP when a story's v2 mean exceeds its v1 mean by at least 0.10 and neither story
  falls by more than 0.05; HARM when either falls by at least 0.10; otherwise HOLD.
- **Fidelity to the drawing (library):** mean same-parent share against the reference at least 0.75 MET.
- **Confirmation:** the confirm run scores at least 0.90 against the reference. Below that the bench (task, output
  shape or scorer) is wrong and is fixed before any rules arm is read.
- **Floor:** no bar; it is reported. If the floor run agrees with the drawing as much as the rules runs do, the rules add
  nothing beyond the folders on that measure, and the record says so.

Size: three runs give three pairs a story a version. That shows a break, not a rate; the record claims no rate, and
adds the second story (a case) rather than more runs to ask whether the rules generalise.

## Diagnosis and judging

Disagreements are read by the lane: for every node two runs place differently, the runs' own `rules` and `judgments`
fields and the rules text are compared to name the rule that let both placements pass, and that rule is tightened. The
scorer is mechanical and fixed before the runs, so no blind judge scores trees; the diagnosis is not blind, which the
record names as a caveat. Tightening may not quote the reference tree's titles or name its parts.

## Budget and models

Runs on Sonnet (claude-sonnet-5-5), one headless session each, 14 runs. Cap: 1.5 million tokens of input, cache
creation and output across all runs, cache reads counted beside it. A run that has not returned in 50 minutes is
stopped and counted as a failed run. If the v1 runs use more than 0.6 million, v2 drops to two runs a story and the
record says so.
