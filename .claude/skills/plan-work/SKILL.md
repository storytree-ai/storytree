---
name: plan-work
description: "How a storytree 0.3 session plans or queues an arc or increment:\n- plan from contracts and split by path or pull request;\n- bound an arc;\n- queue last-lander steps up front, and join work he will try to the project's one review;\n- name a visual check's surface;\n- enforce hard boundaries with tooling;\n- set rules and leave-outs;\n- turn review findings into end states;\n- predict capabilities with the explorer;\n- send another repository's work to its own library.\n\nUse when planning, queueing or reshaping work."
---

<!-- GENERATED from the library's "Planning an arc or an increment" process; do not edit by hand. Regenerate with `pnpm build:guidance`; `pnpm check:guidance` fails when this file has drifted from the library. -->

# Planning an arc or an increment

Plan work from the contracts it makes true, and bound it when you make it. Queue up front every step it leaves to someone else. Name the surface a look is checked on. Enforce hard boundaries with tooling rather than trust.

## When to use

Use it when planning or queueing an arc or an increment, or when turning an owner remark, a review finding or a Fable finding into work.

## Steps

1. Plan from contracts (ADR-1208). Name each contract the increment makes true, and list the faults it fixes as evidence under them.
   - Split it where the contracts' paths differ, or where it will not fit one pull request. Work bigger than one pull request is an arc.
   - Every piece needs a test that can go red and then green.
   - Quote the owner's own words that asked for the work in the increment's body, or the request it came from, with the record they are in. Quote his latest words where he changed his mind, and label any reading of them as a reading. Words left only on the arc or in a voice note do not reach the plan reviewer, who compares the plan with them (ADR-1650).
   - On trial (ADR-1651): when his quoted words are about something he will see or hear (the app, the map, the website, or what his voice session reads him), add the section `## His words to drive` to the body before its plan review. Each top bullet quotes him and says what should be true, and each bullet indented under it is one place it applies: a screen, level or state, or an answer read aloud (voice's `catch_up` with open reports), every one his words cover. His latest words win. After the build the drive agent drives each line at each place, and a mismatch goes back to the builder. Leave the section out when no words of his are about something he sees or hears, and never plan a contract for each of his sentences. The week runs from 2027-01-01; from 2027-01-08 the section is not read until he decides.
2. Bound an arc when you make it (ADR-1321). Its end state names its increments, or a condition an agent can check is done. It never names a time span or "until no more X". When the owner asks for an unbounded arc, push back with a split into goal-scoped arcs.
3. Some steps fall to whichever increment lands last, such as a pick question or a refactor. Queue each now as its own increment waiting on the others (`--waits-on`).
   - **Work he will try joins the project's one review action** (ADR-1661). A project has one open review action for him, never one per arc or round, and an arc's end state asks for no look of its own.
   - Find it first: `storytree arc waits --project <project>`. Make each piece he could see or play something it waits on (`storytree arc increment wait <review> --on <piece> --reason …`); the last piece alone is enough when it waits on the rest.
   - Only when there is none, make it: an increment titled "<project> is ready for your review", `--wait-for owner`, waiting from the start (`--waits-on`) on every open piece of the work he has asked for on that project, on every arc. Work queued later from his feedback joins it too.
   - Its note says where to open it and asks what he thinks, and lists nothing to judge. A piece he could not see or play (a picture check, a repository chore) does not hold it.
4. Ask whether the change can be verified by looking at the frontend: the desktop app, the map or its panels, or the website. If it can:
   - the end state or Done names that surface and how it is checked;
   - its last step takes a picture on freshly merged main (the map with the drive-and-capture-the-map skill) and judges it against what the owner asked;
   - queue it `--machine mint` (ADR-1598);
   - data a surface draws counts, not only its code;
   - when the owner says a surface "still looks like" something not built yet, his remark becomes that look on the building arc's last step.
5. A hard boundary, a rule an agent must not break, is enforced by tooling: a hook that refuses, a fence on what an agent can read, or a check that fails. Plan those increments first, ordered before the work they guard, never as a rule kept by self-report (ADR-1411 D2).
6. A rule every agent on the work must follow goes in its rules (`--rules`, or `edit_plan`'s `rules`). An arc's rules are inherited by its increments and reach the lane's brief and both review briefs. A role's default rule that the work should not keep goes in `--leaves-out` (ADR-1414).
7. Work made from a review's or Fable's finding has an end state naming, in the finding's words, the fault it fixes or the contract it meets.
   - Read the accepted decisions on that surface first. If the end state would contradict one, the thing works as decided: drop it. Bring it to the owner, naming the decision, only when it is a real fault (ADR-1606 D5).
   - Never queue taste, or label or name placement, that he has not complained about (ADR-1606 D2).
8. Work that will reverse something an earlier increment landed names that increment when you queue it (ADR-1633): `overtakes` on `queue_increment` or `edit_plan`, or `--overtakes <increment> --extent <whole|part> --no-longer-holds <line>`.
   - The line says what no longer holds, in content. Choose `part` when anything the earlier one landed still stands.
   - The earlier increment shows it only once this one lands.
9. Queueing in storytree's own project:
   - give its text and contracts to the explorer, then pass its predicted `--capabilities a,b`, or `--none-needed <reason>`; queueing with neither is refused (ADR-1528 D3);
   - a new public library method also crosses "7 · Expose the API";
   - the list is a prediction, never a claim.
10. Work whose pull request lands on another repository (storytree-ai/storytree-website) is queued in that repository's own library, from its checkout. It never goes on a storytree arc.
11. Work that waits on an owner answer not yet asked is born held: raise the question first, then queue the work `--held-on <question>`. Never queue first and hold after: the pool can dispatch it in between.
12. Ask for a research record only when the work informs a choice still open and brings new evidence, from outside sources or a designed study (ADR-1447): every research record is told to the owner by itself. A plan, a cut, an inventory, a reading of whether landed work did its job or the cause of an incident goes on the increment's own body, and its Done says so. Later work cites it by the increment's id.

## Surfaces

The `queue_increment`, `edit_plan` and `plan_arc` tools, or `storytree arc new` and `storytree arc increment new|edit`. The explorer subagent, for the capability prediction.

## Failure modes

- A step left to "the session that lands last", which then falls to no one.
- A review of its own for each arc or round, or one that reaches him while work he asked for on that project is still open.
- A hard boundary kept by self-report.
- Queued taste work, or an end state written from a finding that contradicts an accepted decision.
- Queueing work and holding it after, so the pool dispatches it in between.

## Verification

Queueing in storytree's own project is refused without `--capabilities` or `--none-needed`. The plan reviewer checks each increment's contracts, Done, capabilities, decisions and surface.

## Stands on

Notes in the library; find one by its title with the MCP server's `search_notes`.

- Decompose by testability; delegate the glue
