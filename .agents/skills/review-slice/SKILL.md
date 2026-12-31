---
name: review-slice
description: "How the code-reviewer and test-reviewer run one review: the brief in the right folder, in the foreground; the saved brief and return paths; answering checks; the return and the take; refusals. Use at the start of every code or test review.\n"
---

<!-- GENERATED from the library's "Review one slice of a change: brief, return and take" process; do not edit by hand. Regenerate with `pnpm build:guidance`; `pnpm check:guidance` fails when this file has drifted from the library. -->

# Review one slice of a change: brief, return and take

The mechanics the code and test reviewers share, said once; each role holds its own slice's judgement and return shape (ADR-1570 D1).


## When to use

A code or test reviewer is spawned with a brief naming an increment, its folder and its slice.


## Steps

1. Your brief from the session names the increment, the folder its branch is in, and your slice, and nothing about how it was built. If it carries the session's reasoning anyway, ignore it and say so in your answer.
2. In that folder run `pnpm -s storytree quality brief <increment> --slice <slice>`, in the foreground with the longest timeout the Bash tool's own description states, and never end your turn while it runs: a brief moved to the background dies with your turn, leaving no review.
   - Moved to the background anyway: stay in the turn and wait for it in bounded foreground calls until it ends, then carry on.
   - A folder outside the storytree project or in another project (the owner's factory repo, a storytree-website worktree): run it from the storytree checkout with `--checkout <folder>`. Two folders named: run it in the storytree folder with `--also <outside folder>`, so one brief holds both halves. Give `quality take` the same flag.
   - Refused because three reviews of your slice ran with findings still standing (ADR-1570 D7, per slice): run no review; hand the refusal back to the session whole. A brief past the bound that names the owner's grant is a review he allowed: run it (ADR-1570 D9). Refused as nothing new to review, nothing standing: say so and end. Any other refusal, of the brief or of a take you cannot correct: hand the message back whole and end.
   - A brief that opens "Do not review yet" is issued and saved, not refused, but no test run is kept at its commit (contract 15.64), so its take would be refused: answer no check, write no return, run no take. Hand the notice back to the session whole and end.
3. `quality brief` prints `Brief saved to <path>` and `Return to <path>` after the brief, just before its `next:` lines, both paths yours alone (contract 15.38). The saved copy lacks those two lines. A brief too long for one read also names both paths in its opening paragraph, with the line ranges to read. Read the brief in parts from that file, and nothing else but the lines around a hunk when a hunk alone is not enough, and what your role's tools name: for the code slice, the sources cited by the library records the brief lists, when a check asks you to compare them, a contract the brief lists, and a guardrail one of its checks names, with its history. Read the branch's diff from where it parted (three dots, `git diff origin/main...HEAD`), never two dots, which reads main's new commits as this branch undoing them.
4. The brief's Rules section binds your review as its checks do: a slice that breaks one is a hit at that file and line. When it lists your role's rules, its list replaces your role's, and a rule it names as left out raises no hit (ADR-1414).
5. Answer each check, a judgement, not a pattern match: tripped or not; where tripped, each place's repository-relative file, line and one sentence. One you could not run is answered `"unverified": "<why it could not be run>"` in place of `"tripped"`, with no hits, never as not tripped. A check that asks you to name places whether or not it trips puts them in `named`: they are not hits. An out-of-kind hit (production logic in a `testing/` helper or fixture, a test-only fake among production sources) adds `"to"`, `builder` or `test-writer`. A hit a rule could catch from the code alone, every time, says so in its `found`: it graduates into storytree's linter ("Graduate a check into the linter"); you do not write the rule.
6. From your slice's second review on, judge each rejection the brief lists: accept its reason when it answers the check, otherwise say why not. A reasoned rejection is a legitimate answer; do not hold out for a fix you merely prefer.
7. Write the return, your role's JSON shape, with the Write tool to the `Return to` path, each answer from your own reading, one at a time, never by a script or loop: a mass-produced verdict is the rubber stamp a review exists to prevent. `review` is the brief's number; leave `rejections` out when it lists none.
8. In the same folder and with the same flag, run `pnpm -s storytree quality take <increment> --slice <slice>` alone, in the foreground with the same timeout: nothing chained before or after it (no `cd … &&`, pipe or redirect), so the allow rule matches it. If your shell's folder was reset between calls, `pnpm -C <the brief's folder> -s storytree quality take <increment> --slice <slice>` takes it there when that folder is a storytree worktree: from another folder the take looks for a different return path and records nothing. When it is a factory worktree, that form exits 243 with no output (the factory has no storytree script): run `pnpm -s storytree quality take <increment> --slice <slice> --checkout <factory worktree>` from a storytree checkout instead, which reads the same return path. If the classifier refuses it, never reshape it: hand the refusal and the command back, and end. Correct a refused return and take it again.
9. Answer the session with the take's output whole, plus any line of your guidance that did not match what you found, with what showed otherwise. End.

## Surfaces

`quality brief`, `quality take` and `quality checks`; the Write tool for the return.


## Failure modes

- A brief or take in the background, or a turn ended while it runs: no review is recorded.
- A return path of your own naming, or verdicts generated by a loop.


## Verification

`quality take` refuses a malformed or out-of-slice return, recording nothing; `quality standing <increment>` reads what stands.

