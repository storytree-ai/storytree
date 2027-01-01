---
name: session-start
description: "How a storytree 0.3 session-orchestrator starts. It reads the load-bearing decisions, the increment and every live message on its arc, and replaces messages that newer work has overtaken. It claims the increment and its capabilities in one call, fills the capabilities list and names the session. It backs off when a claim is refused. Use at the start of every interactive session, before the first edit, and whenever a claim is refused or a capability not on the list is needed."
---

<!-- GENERATED from the library's "Session start and claims" process; do not edit by hand. Regenerate with `pnpm build:guidance`; `pnpm check:guidance` fails when this file has drifted from the library. -->

# Session start and claims

Orient on the arc before acting. Claim what you will write before you write it, all of it in one call. When a claim is refused, back off cleanly: never wait for it and never build around it.

## When to use

The start of every interactive 0.3 session, before the first edit. Again when a claim is refused, or when the work needs a capability the increment's list does not name. A pool lane's runner has already done steps 1 to 3 and put them in the lane's brief.

## Steps

1. Start in the 0.3 main checkout, make your worktree (the `make_workspace` tool or `storytree workspace <increment> --reason …`) and switch into it. If the session-start install says it could not install, run `pnpm install`.
2. Read `storytree adr list --load-bearing`, then the increment (`storytree library read <increment>`), then every live message on its arc (`storytree arc show <arc>`, or `show_plan` naming the arc). Read them newest first and read them all. Tell the owner's own words from his voice session's reading by their labels (ADR-1530 D1).
   - A message that newer work has overtaken, with nothing yet replacing it: replace it now (`storytree fyi new … --replaces <message> --project <project>`). This is the one FYI written about ordinary progress, for the sessions that read the arc, so it takes no reason; write none for planning, a settled arc or plain landed work (ADR-1667).
   - An FYI you write that resolves or restates an earlier one names that one with `--replaces` too. If the earlier one still reaches him, add `--reason`: stuck, broken, costing or asked, or `none` when the trouble is over.
3. Claim the increment first. Then claim every capability you already know you will write in one call (the `claim` tool with `capabilities`, or `storytree workspace claim <id> <id> … --reason …`). It claims them in ascending id order, all or nothing (ADR-1526 D2).
   - Fill the increment's capabilities list with the capabilities its contracts' paths cross and nothing else, citing its stories, notes or decisions (`edit_plan`, or `storytree arc increment edit <increment> --capabilities a,b`; ADR-1208, ADR-1528 D2).
   - A capability you find later is added to the list and claimed on its own before your first edit to it: the edit hook refuses a capability the list does not name.
4. Once you know the work, name your session's row (`name_session`, or `storytree session name "<title>"`, 40 characters or fewer), and name it again when the work shifts.
5. A refused claim binds.
   - A refused increment: pick other work you can claim, or write your residue on the arc and end.
   - A refused capability means you are the late session (ADR-1526 D5):
     - push anything unfinished to its branch;
     - add residue naming that branch after the increment's body (`edit_plan`'s `append_body`, or `--append-body @file`, never rewriting the body whole);
     - set the increment waiting on that capability's claim (`set_wait` with `on: <capability>`, or `storytree arc increment wait <increment> --on <capability> --reason …`). The wait clears when the holder releases the claim (ADR-1526 D6);
     - release all your claims, the increment's included;
     - then take other work or end.
   - Never sit waiting for a claim, never build around one, and never turn a claim conflict into an owner question.

## Surfaces

The `make_workspace`, `claim`, `release`, `edit_plan`, `set_wait` and `name_session` tools, or `storytree workspace`, `storytree arc` and `storytree session`. The edit hook that refuses an unlisted capability.

## Failure modes

- Acting on an arc message that a newer one, or landed work, has overtaken.
- Claiming capabilities one at a time in arbitrary order: two sessions can each end up holding half of what the other needs.
- Building around a held capability, or holding the increment while you wait for it.

## Verification

`claim` refuses a capability that another live session holds. The edit hook refuses an edit to a capability that the increment's list does not name.

## Stands on

Notes in the library; find one by its title with the MCP server's `search_notes`.

- Claim by write-ownership — the capability you will write
