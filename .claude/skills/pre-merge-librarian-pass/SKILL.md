---
name: pre-merge-librarian-pass
description: "After green and before opening the PR: graduate what this session learned (always), and curate the decision log and guidance notes (only when the trigger fires)."
---

<!-- GENERATED from the library's "Pre-merge librarian pass" process; do not edit by hand. Regenerate with `pnpm build:guidance`; `pnpm check:guidance` fails when this file has drifted from the library. -->

# Pre-merge librarian pass

Every landing runs the librarian pass after the unit is green and BEFORE `gh pr create`. It has two halves with different triggers: GRADUATION runs every time, because only this session holds that knowledge and it evaporates when the session ends; CURATION runs when the branch or the session touched curated material, because a stale decision is shared and any later session can repair it. Under pressure the half that gets skipped is graduation - the one nobody else can ever do.

## When to use

Sequence: green unit -> retro (friction / re-steer capture) -> this pass -> open PR -> CI automerges. Graduation: always. Curation fires when the diff against merge-base(origin/main, HEAD) touches generated guidance files (CLAUDE.md, AGENTS.md, agent directories), OR this session wrote a decision, agent, principle, guardrail, pattern, process or open-question note. It fails wide: any doubt fires it; skipping means you can SHOW nothing curated was touched.

## Steps

1. Decide whether curation fires (diff + your own library writes). Graduation runs regardless.
2. Graduate: for each memory, friction item or rule this session learned that should outlast it, extract the durable essence (a principle, definition, process) - never the event record ("this PR, this date"), which stays in git and on the arc. Search first (the `search_notes` tool or `storytree library search`, your choice) and edit the closest existing note before making a new one.
3. Clear what graduated (delete the memory it came from - a kept copy lets sessions read the cache instead of the library). A reviewed memory that will not graduate is kept deliberately, not deleted: machine traps and closed-arc pointers still save real rework.
4. Drain friction at every landing, whatever the branch touched: the `friction_drain` tool or `storytree friction drain --project <project>` lists up to three unrouted reports other sessions filed, most recurrences first; judge each by the Friction adjudication process and record one route with its reason (the `route` tool or `storytree friction route <friction> --to … --reason … --project <project>`, adding the pull request it was discharged by when its fix already landed). Never route your own branch's reports.
5. Drain health the same way (ADR-0825 D4): the `health_worklist` tool or `storytree health worklist` gives the three oldest capabilities that are not healthy, each with its reason and who moves it; route each once, to an increment whose capabilities list names it (queued on an active arc that already owns what it fixes, or else on a new small arc scoped to that, never on a catch-all: ADR-0792), to a fix on its own pull request, or, for every item the owner moves, to a question on its arc holding that increment. Never mark one on the land instead. A capability on an open increment's capabilities list is already routed and not offered again until that increment closes.
6. If curation fires (the branch touched decisions, agent roles or the notes they stand on, or this session wrote such a note): have the librarian-curator keep the decision log honest (every accepted decision true in full; correct overtaken text in place; a genuine re-decision is a new decision that supersedes the old; a topic whose current rule can be read only by joining several decisions is consolidated into one successor, by the librarian-curator role's DECISION LOG duty), file each decision this session wrote or edited (the worklist's unfiled list) on its story's or capability's shelf, or name it whole-project (ADR-0631) in the debrief, and settle or retire stale open questions - settle one that got an answer, retire only one that was wrong; retiring an answered question destroys the answer.
7. If you edited guidance notes, regenerate once after all writes land (`pnpm build:guidance`), commit the diff, and re-run `pnpm check:guidance`.
8. Check replaces links, at every landing (ADR-1494 D2): read the live messages of the arc the landing's increment is on (`storytree arc show <arc>`, or the `show_plan` tool naming that arc). For each one the branch's work overtook (a fault it reports now fixed, a change it asks for now built, a state it describes now changed) that no newer message replaces, record the newer message naming it: an FYI saying what the landing changed, `storytree fyi new --title … --what @<file> --about <increment> --replaces <message>,… --project <project>`. A question the work answered is settled with its answer, never replaced. Overtaken on another arc: the same, about that arc's work.
9. Then open the PR. Say in the debrief what each drain routed, or that it was empty, what the replaces check replaced, or that nothing on the arc was overtaken, and if curation had nothing to do, say so in one line.

## Surfaces

The library through either front door, offered as equal options (ADR-0793): the MCP server's tools, or `storytree library` (search, read, edit, new, history) and `storytree adr` / `storytree question`; the librarian package (graduation queue); git diff for the trigger; generated guidance files.

## Failure modes

- Running it after `gh pr create`: the PR automerged in minutes and the pass edited a dead branch.
- Skipping graduation because curation did not fire - the predictable error under time pressure.
- Guessing "probably nothing to curate" instead of showing it.
- Skipping silently: an unmentioned skip reads as a forgotten one.
- Draining memories that belong to a sibling session still in flight (the memory queue is per machine).
- Regenerating guidance while library writes are still landing: truncated generated text.
- Landing work that overtook a live message on its arc with no "replaces" link: the stale message stays live, read to him and to the next lane as current (on 7 Dec a pool alarm was read to him as live after another FYI had reported it resolved).

## Verification

Nothing checks that the pass ran, by design: a rung could only read a proxy that is producible without the judgment. `pnpm check:guidance` catches only a missing regeneration.
