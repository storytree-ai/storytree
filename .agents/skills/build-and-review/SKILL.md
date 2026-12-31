---
name: build-and-review
description: "How a storytree 0.3 session-orchestrator builds an increment. It focuses the map, has the plan reviewed, hands red tests to the test writer and green code to the builder, then puts the change through fresh code and test reviews. It routes and answers review hits, handles a refused fourth brief (the panel, an on-main defect, an owner grant), and runs the gate. Use from the first edit of a claimed increment until `pnpm gate` passes."
---

<!-- GENERATED from the library's "Build and review loop" process; do not edit by hand. Regenerate with `pnpm build:guidance`; `pnpm check:guidance` fails when this file has drifted from the library. -->

# Build and review loop

Have the plan reviewed, then the test writer writes red tests and the builder turns them green. Two fresh reviewers judge the green change, one per slice, until no finding stands. Only then does it go to the gate.

## When to use

An increment is claimed and you are about to build it. Use it again at each review round, and when a review brief is refused.

## Steps

1. Focus the map on the files you will change (the `focus` tool or `storytree map --select file:<path>`). Update or retire any contract the change overtakes, or raise it for the owner when it needs his decision.
2. **Plan review** (ADR-1594, ADR-1595):
   - Append to the increment's body each function or job you will add or change, and where: the story node, the package and the capability (`edit_plan`'s `append_body`).
   - Check that the body quotes the owner's own words that asked for the work, or the request it came from; add them if not. The reviewer compares the plan with what it finds there (ADR-1650).
   - When those words are about something he will see or hear, check the body lists them, with every place each applies, under `## His words to drive` ("Planning an arc or an increment", step 1; on trial, ADR-1651). The code review drives the lines the last plan review read, and is refused when the body's have changed since: have the plan reviewed again.
   - Spawn a fresh `plan-reviewer`, briefed only with the increment and the worktree.
   - Fix the plan, or reject each hit with a reason (`storytree quality answer <hit> fixed|rejected [--reason …] --increment <increment>`).
   - Review again while `storytree quality standing <increment>` lists a plan finding.
3. **Two agents** (ADR-1355 D2):
   - Spawn the `test-writer` with the increment, the worktree and the contracts to pin. It sees each test red and returns a table mapping each test to its contract.
   - Then spawn the `builder` with those red tests; use the `frontend-builder` for a visual unit or anything drawn on the map or its panels. Both commit on your branch.
   - A builder that judges a test wrong hands it back. Send the hand-back to the test writer, which changes the test or says why it is right: one round. A contract it finds unclear is escalated.
   - A change with no test to write needs only the builder, and a test-only change needs only the test writer.
4. Add no new test infrastructure (a checker, harness or fixture framework) without a named product behaviour that needs it. Port 0.2's behaviour, never its code. Before leaving a piece of 0.2 out, measure whether it lasted there and record that (ADR-0639).
5. Once green:
   - commit, then run `pnpm test` at that commit, so the code review finds the run and records the contracts it reached (ADR-1571 D4);
   - spawn a fresh `code-reviewer` and a fresh `test-reviewer`, each briefed with only the increment, the worktree and its slice, never your reasoning.
6. **Answer every hit.** Take each hit's number, file and line from `quality standing` or `quality take`'s return, never from the reviewer's prose.
   - A code hit that a test can pin goes first to the test writer, which turns each distinct point the finding makes into its own failing test; then the builder turns them green.
   - A hit no test can pin goes to the builder. You may send a pinnable one straight to the builder, saying why in the hit's answer (ADR-1570 D6).
   - Record each answer: `quality answer <hit> fixed|rejected … --increment <increment>`. A contract not met is fixed, or put to the owner.
   - A failed drive of his words (its id holds `#words-`) goes back to the builder and is never answered on main. If the failure itself was wrong, record that with `storytree quality false-alarm <increment> <drive> --reason …`; it is for the trial's count and clears nothing, so review again.
   - While a slice lists a finding, commit and review that slice again.
7. **A slice's fourth brief is refused** (three reviews with findings standing, ADR-1570 D7). The brief is refused only while a finding stands, so read what the refusal lists:
   - Every finding listed is a hit: fix each one, commit, and answer it `fixed`. The next brief then runs, with no panel and no grant (contract 17.3). Never answer `fixed` for a hit you have not fixed.
   - A hit you reject still stands, and so does a contract not met or a failed drive, whatever you have fixed. With any of those listed, do what the refusal says, as below.
   - Convene the panel it names (`storytree quality panel <increment> --slice …`): three fresh subagents, two `blind-reviewer` judges and one adversary (ADR-1423). Or escalate with the escalate skill, quoting the standing findings and any panel verdict.
   - A refusal saying every standing finding is a defect origin/main also has raises no question. Wait on the fix it names, or on one you queue on the defect's arc, and end (ADR-1570 D8).
   - An owner grant of one more review is recorded before that review (`storytree quality grant <increment> <question> --slice …`, ADR-1570 D9).
8. Run `pnpm gate`, or `pnpm run gate --guidance` when roles or their notes changed only in the library. Scope flags and reading a narrow green are in "Affected-only test scope". `pnpm test-ratio` is a report to read at an increment boundary, never a gate.
   - Once the gate passes, delete what the drive agent heard (`/tmp/qa-<increment>-pictures/heard-*`): it holds the owner's private notes.

## Surfaces

The `plan-reviewer`, `test-writer`, `builder`, `frontend-builder`, `code-reviewer`, `test-reviewer` and `blind-reviewer` subagents. `storytree quality brief|take|answer|standing|panel|grant`. `pnpm test` and `pnpm gate`.

## Failure modes

- Briefing a reviewer with your own reasoning: its independence is gone.
- Taking hit numbers from a reviewer's prose summary, whose order need not match.
- Fixing a pinnable finding with no test, so it can come back unseen.
- Going to the gate while a slice still lists a finding.

## Verification

A project hook refuses test code from any agent but the test writer, and refuses anything else from the test writer. `quality standing` lists what still stands. A slice's fourth brief is refused past the bound. `pnpm gate` prints a PASS / FAIL / NOT RUN table.

## Stands on

Notes in the library; find one by its title with the MCP server's `search_notes`.

- Parallel build-lane fan-out
- Affected-only test scope
