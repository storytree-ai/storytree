---
name: escalate
description: "How a storytree 0.3 session hands work to the owner:\n- tell a question from an owner wait;\n- write a wait's note, why and rank;\n- check the arc's open questions and raise one he can answer cold;\n- hold work on a question that has not been asked yet;\n- escalate as a landing;\n- settle, retire or record his answer and acts;\n- hold or close an increment he stops.\n\nUse at any owner-level call, blocked landing, owner act, answer or redirection."
---

<!-- GENERATED from the library's "Escalation: questions and owner waits" process; do not edit by hand. Regenerate with `pnpm build:guidance`; `pnpm check:guidance` fails when this file has drifted from the library. -->

# Escalation: questions and owner waits

A choice only the owner can make becomes a question on its arc, written so he can answer it cold. An act only he can take, with no choice in it, becomes an owner wait. Escalating is a landing: land what is green, write the residue, release the claims and end. His answer or act is recorded at once on the record it affects.

## When to use

- An owner-level call or a blocked landing.
- A step only the owner can take.
- His answer, his act, or his redirection of work arrives.

## Steps

1. **Decision or act?** If there are real options he must choose between, it is a question. A step only he can take, with no choice in it (a sign-in, a sudo command, a GitHub setting, a key), is an owner wait (ADR-1654 D1, D5). Before asking about a machine or a setting, check that machine's own record (its config files, its sudo log) for whether he already did it.
2. **Owner wait.** Set it with `set_wait` (with `why`), or `storytree arc increment wait <increment> --for owner --note … --why … [--rank <n>]`. When nothing holds it yet, use `storytree arc increment new … --wait-for owner --wait-note … --wait-why …`.
   - A review of something he will try is never a wait of its own: it joins the project's one review action, held until all the work he asked for there has landed (ADR-1661; "Planning an arc or an increment", step 3).
   - The note says how to do it. It leaves out readiness ("once X merges"): that is a wait on the work, or an event wait.
   - The why says in a line what it protects or unblocks, never why it outranks his others.
   - Rank it 1 first (ADR-1607 D8): a live exposure closed, then the agent work it unblocks, then a date to beat, then tidiness.
3. **Question.**
   - First read the arc's open questions (`storytree question list --arc <arc>`). Raise nothing when one already asks the same choice; otherwise name what yours replaces (`--replaces`).
   - Raise it with `raise_question`, or `storytree question new --arc <arc> --title … --stakes … --statement … --context … --options … --recommendation … [--hold <increment>]`.
   - Write it so he can answer cold:
     - stakes first: what part of the system, then why it needs him;
     - every term glossed;
     - a non-binding recommendation with its reason, or a statement of why there is none;
     - the real options with both sides of each;
     - an analogy that says where it breaks;
     - a diagram when the subject is a structure or a flow.
   - In conversation, lead with what, why and the recommended option. Give the other options only when he asks or turns it down.
   - Work that waits on an answer not yet asked is born held: raise first, then queue it `--held-on <question>`.
4. **Escalating is a landing** (ADR-1529 D2):
   - land the green, coherent slice;
   - push the rest to its branch;
   - append residue to the increment: what was attempted, what is done, what is not, what you asked, what the next session needs, and the branch;
   - raise the question or set the wait, which releases your claims on the work it holds;
   - close out and end.

   Waiting for CI or the merge queue needs no live session, because a hand-over keeps your claims for the pull request. An inline approval acted on in the same turn needs no question.
5. **His answer** is settled in the same landing as the decision that records it (`settle_question`, or `storytree question settle <question> --answer <his words> --arc <arc>`). Retitle each open increment whose title stands for that answer with its result (ADR-1653 D5).
   - Retire only a question that was wrong to ask (`retire_question`): retiring an answered one destroys the answer.
   - Of two open questions asking the same choice, retire the later one with `--reason "duplicate of <earlier>: …"` (ADR-1607 D5).
6. **His act done in the session** is recorded at once on the record it affects: settle its question, clear its wait (`clear_wait`, or `storytree arc increment unwait <increment> --for owner --reason …`, saying what he did), or note it on the arc.
7. **When he stops an increment** (halts it, or says it needs a rethink), hold or close it in the same turn, or the pool hands it to another lane. Then release your claims on it.
   - Hold it on a question when the rethink is his call (`--hold`).
   - Hold it on an owner wait when only his act unblocks it.
   - Close it `--disposition withdrawn` with a note when he drops it or a new increment replaces it.

## Surfaces

The `raise_question`, `settle_question`, `retire_question`, `set_wait` and `clear_wait` tools, or `storytree question` and `storytree arc increment wait|unwait`.

## Failure modes

- Retiring an answered question, which destroys his answer.
- Queueing work first and holding it after, so the pool dispatches it in between.
- Sitting on an unmerged branch, holding a claim, while you wait for him.
- Asking about a machine setting he has already changed.
- A duplicate question, or two linked questions that ask the same choice.

## Verification

`arc waits` and the sessions list show each wait and its holder. The arc's open questions list each unsettled choice. Nothing checks that a question can be answered cold: that check is the owner's.

## Stands on

Notes in the library; find one by its title with the MCP server's `search_notes`.

- Register follows audience
