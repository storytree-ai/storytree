// Capability 6 · Tool server (the MCP server)
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { hostname } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { librarianTools, roundDue, worklist } from "@storytree/library/librarian";
import { z } from "zod";

import { nameThisMachine } from "@storytree/session-management/machines";
import { recordFriction, route } from "@storytree/session-management/friction";
import type { ToolExtension } from "./index.js";
import { CARD_WORD_BUDGET, cardWords } from "../instructions/habits.js";
import { claim, readClaims } from "@storytree/session-management";
import { claudeCode, codex, idOf, withAgent } from "../testing/agent.js";
import { countingStore, longHistory } from "@storytree/project-and-caller/testing/egress";
import { git, withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, placeTestServer, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { FOUNDED, planned, TOOLS, withProject } from "../testing/tool-world.js";

test("6.4 a held claim refusal explains the running command and the close-out disagreement", async () => {
  await withProject(async ({ folder, log, project }) => {
    await withAgent(folder, claudeCode("contender"), async (agent) => {
      const { capability } = await planned(agent);
      const own = { session: "holder", harness: "codex", source: "hook", folder, branch: "main", machine: "mint" } as const;
      await log.append(project, { ...own, kind: "claimed", capability, reason: "unfinished work" });
      await log.append(project, { ...own, kind: "command-started", call: "lost-finish", command: "pnpm test" });
      await log.append(project, { ...own, kind: "closed-out", safe: true, why: "claimed done", running: 1 });
      const refused = await agent.call("claim", { capability, reason: "next writer" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /session holder/);
      assert.match(refused.text, /binds:.*command is still recorded as running/);
      assert.match(refused.text, /1 run of its own still runs/);
    });
  });
});

test("6.4 a held claim refusal names the increment its holder holds the work for, and when it is free; a holder holding no increment is named with neither", async () => {
  await withProject(async ({ folder, log, project }) => {
    await withAgent(folder, claudeCode("contender"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const increment = idOf(await agent.call("park_increment", { arc, title: "Sign-up form", objective: "Build it", body: "Red then green" }));
      const loose = idOf(await agent.call("plan_capability", { story, title: "Welcome mail", ...FOUNDED }));
      const own = { session: "holder", harness: "codex", source: "hook", folder, branch: "main", machine: "mint" } as const;
      await log.append(project, { ...own, kind: "claimed", increment, reason: "driving the form" });
      await log.append(project, { ...own, kind: "claimed", capability, reason: "building the form" });
      await log.append(project, { ...own, session: "loner", kind: "claimed", capability: loose, reason: "writing the mail" });
      const refused = await agent.call("claim", { capability, reason: "next writer" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, new RegExp(`session holder for ${increment} \\(building the form\\)`));
      assert.match(refused.text, new RegExp(`wait on its claim \\(set_wait with on: ${capability}\\), which clears the moment its holder releases it`), "a refused capability is waited on by its claim (ADR-1228 D1)");
      const alone = await agent.call("claim", { capability: loose, reason: "next writer" });
      assert.equal(alone.isError, true);
      assert.match(alone.text, /session loner \(writing the mail\)/);
      assert.doesNotMatch(alone.text, /free once/);
    });
  });
});

test("11.5 close_out reports the calling session's released claims, and a repeated call releases none", async () => {
  await withProject(async ({ folder, log, project }) => {
    await withAgent(folder, claudeCode("closing"), async (agent) => {
      const { capability } = await planned(agent);
      assert.equal((await agent.call("claim", { capability, reason: "finish work" })).isError, false);
      const answer = await agent.call("close_out", { safe: false, why: "handoff" });
      assert.equal(answer.isError, false, answer.text);
      assert.match(answer.text, new RegExp(`Released claims: ${capability}`));
      assert.deepEqual(answer.data?.released, [capability]);
      assert.deepEqual(await readClaims(log, project), []);
      const again = await agent.call("close_out", { safe: false, why: "already handed off" });
      assert.deepEqual(again.data?.released, []);
      assert.match(again.text, /No claims to release/);
    });
  });
});

test("10.2 it sets a wait with a reason, and a claim on the waiting increment is refused naming it; it clears the wait, and the claim succeeds; a wait that would close a loop gets the library's refusal as a readable answer", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const park = async (title: string) => idOf(await agent.call("park_increment", { arc, title, objective: `Build ${title}`, body: `${title}, red then green` }));
      const form = await park("Email form");
      const confirm = await park("Confirmation email");

      assert.equal((await agent.call("set_wait", { waiter: confirm, on: form, reason: "it sends what the form collects" })).isError, false);
      const refused = await agent.call("claim", { increment: confirm, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.ok(refused.text.includes(form) && refused.text.includes("it sends what the form collects"), refused.text);

      const loop = await agent.call("set_wait", { waiter: form, on: confirm, reason: "round and round" });
      assert.equal(loop.isError, true);
      assert.match(loop.text, /loop/);

      assert.equal((await agent.call("clear_wait", { waiter: confirm, on: form, reason: "the form landed" })).isError, false);
      assert.deepEqual(await library.waitHolds(confirm), []);
      assert.equal((await agent.call("claim", { increment: confirm, reason: "driving it" })).isError, false);
    });
  });
});

test("10.18 clear_wait records why the wait was cleared in the record's history, and refuses a clear that gives no reason, with nothing written; with `claim`, its claim's reason is kept", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const park = async (title: string) => idOf(await agent.call("park_increment", { arc, title, objective: `Build ${title}`, body: `${title}, red then green` }));
      const [form, dispatcher, upload] = [await park("Email form"), await park("Re-register the dispatcher"), await park("Upload")];
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
      assert.equal((await agent.call("set_wait", { waiter: dispatcher, on: form, reason: "it needs the form" })).isError, false);
      assert.equal((await agent.call("set_wait", { waiter: dispatcher, for: "owner", note: "re-register the laptop's dispatcher", why: "the laptop takes no lanes" })).isError, false);
      assert.equal((await agent.call("set_wait", { waiter: dispatcher, for: "event", note: "the release build", check_back: tomorrow })).isError, false);
      const reasonOf = async (id: string) => (await library.history({ id })).at(-1)?.reason;

      const before = (await library.changesSince(0)).cursor;
      for (const bare of [{ on: form }, { for: "owner" }, { for: "event" }]) {
        const refused = await agent.call("clear_wait", { waiter: dispatcher, ...bare });
        assert.equal(refused.isError, true, JSON.stringify(bare));
        assert.match(refused.text, /reason/);
      }
      assert.deepEqual((await library.changesSince(before)).changes, [], "a bare clear writes nothing");

      for (const [cleared, reason] of [[{ on: form }, "the form is no longer needed"], [{ for: "owner" }, "he re-registered it on 2026-11-05"], [{ for: "event" }, "the release build is out"]] as const) {
        assert.equal((await agent.call("clear_wait", { waiter: dispatcher, ...cleared, reason })).isError, false);
        assert.equal(await reasonOf(dispatcher), reason);
      }

      assert.equal((await agent.call("set_wait", { waiter: upload, for: "owner", note: "sign in", why: "it unblocks the upload" })).isError, false);
      assert.equal((await agent.call("clear_wait", { waiter: upload, for: "owner", claim: "finishing the upload" })).isError, false);
      assert.match((await reasonOf(upload)) ?? "", /finishing the upload/);
    });
  });
});

test("10.6 it sets a wait for the owner, with its why and any rank, or an outside event, with a note, and a claim on it is refused naming the note; an event wait needs a check-back day; it clears the wait, and the claim succeeds; clearing an owner wait with `claim` holds the increment before the wait is gone", async () => {
  await withProject(async ({ folder, library, log, project }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const install = idOf(await agent.call("park_increment", { arc, title: "Real install", objective: "Install it for real", body: "On the old laptop" }));
      const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

      const undated = await agent.call("set_wait", { waiter: install, for: "event", note: "the next release build" });
      assert.equal(undated.isError, true);
      assert.match(undated.text, /check-back day/);
      const unjustified = await agent.call("set_wait", { waiter: install, for: "owner", note: "run the NSIS install on the old laptop" });
      assert.equal(unjustified.isError, true);
      assert.match(unjustified.text, /needs a why/);
      assert.equal((await agent.call("set_wait", { waiter: install, for: "owner", note: "run the NSIS install on the old laptop", why: "it unblocks the work" })).isError, false);
      const ranked = await agent.call("set_wait", { waiter: install, for: "owner", rank: 2 });
      assert.equal(ranked.isError, false, ranked.text);
      assert.match(ranked.text, /waits for the owner: run the NSIS install on the old laptop\./, "re-ranked, it keeps its note");
      assert.deepEqual((await library.waitsFor(install)).map(({ why, rank }) => ({ why, rank })), [{ why: "it unblocks the work", rank: 2 }]);
      assert.equal((await agent.call("set_wait", { waiter: install, for: "event", note: "the next release build", check_back: tomorrow })).isError, false);
      const refused = await agent.call("claim", { increment: install, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.ok(refused.text.includes("run the NSIS install on the old laptop") && refused.text.includes("the next release build"), refused.text);

      assert.equal((await agent.call("clear_wait", { waiter: install, for: "owner", reason: "he ran the install" })).isError, false);
      assert.equal((await agent.call("clear_wait", { waiter: install, for: "event", reason: "the release build is out" })).isError, false);
      assert.deepEqual(await library.waitsFor(install), []);
      assert.equal((await agent.call("claim", { increment: install, reason: "driving it" })).isError, false);

      const signIn = idOf(await agent.call("park_increment", { arc, title: "Sign in", objective: "Sign in to the store", body: "Once the owner has an account" }));
      assert.equal((await agent.call("set_wait", { waiter: signIn, for: "owner", note: "make the store account", why: "it unblocks the work" })).isError, false);
      const finishing = await agent.call("clear_wait", { waiter: signIn, for: "owner", claim: "finishing the sign-in" });
      assert.equal(finishing.isError, false, finishing.text);
      assert.deepEqual(await library.waitsFor(signIn), []);
      assert.equal((await readClaims(log, project)).find((one) => one.increment === signIn)?.reason, "finishing the sign-in", "held from the clear on");
    });
  });
});

test("13.3 it corrects a note's wording in place: the note keeps its id with the new words, only the fields given change, and a note that is not there, or a field its kind does not have, gets a readable refusal", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { capability } = await planned(agent);
      const decision = idOf(await agent.call("write_note", { kind: "decision", title: "Validate on the server", text: "Clients lie", front_cover_of: capability }));
      const memory = idOf(await agent.call("write_note", { kind: "definition", term: "Delivery", meaning: "The form tiemout is 30 s", links: [decision] }));

      assert.equal(idOf(await agent.call("correct_note", { id: memory, meaning: "The form timeout is 30 s" })), memory);
      assert.equal(idOf(await agent.call("correct_note", { id: decision, title: "Validate on the server too" })), decision);
      const [cover] = await library.frontCovers(capability).then((shelf) => shelf.filter((note) => note.id === decision));
      assert.deepEqual([cover?.fields.title, cover?.fields.text], ["Validate on the server too", "Clients lie"], "only the title changed");
      assert.deepEqual((await library.search("timeout")).map((note) => note.id), [memory]);
      assert.deepEqual(await library.search("tiemout"), []);

      const missing = await agent.call("correct_note", { id: "no-such-note", text: "anything" });
      assert.equal(missing.isError, true);
      assert.match(missing.text, /no-such-note/);
      const wrongField = await agent.call("correct_note", { id: memory, title: "A definition has no title" });
      assert.equal(wrongField.isError, true);
      assert.deepEqual(await library.search("has no title"), [], "nothing written");
    });
  });
});

test("9.2 it retires a contract and then a capability with a reason, and each is gone from the plan; an id that is not a capability or a contract gets a readable refusal and nothing is retired", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story, arc, capability } = await planned(agent);
      const uncover = async (id: string) => {
        for (const cover of await library.frontCovers(id)) await library.editNote(cover.id, { frontCoverOf: story });
      };
      const kept = idOf(await agent.call("plan_contract", { capability, title: "Rejects a bad email" }));
      const dropped = idOf(await agent.call("plan_contract", { capability, title: "Rejects a long email" }));
      const contractsOf = async () => (await library.projectTree()).stories[0]?.capabilities.find((node) => node.id === capability)?.contracts.map((node) => node.id);

      const retired = await agent.call("retire_from_plan", { id: dropped, reason: "the library caps length already" });
      assert.equal(retired.isError, false, retired.text);
      assert.deepEqual(await contractsOf(), [kept]);
      const { changes } = await library.changesSince(0);
      assert.ok(changes.some((change) => change.recordId === dropped && change.action === "retired"));

      const wrong = await agent.call("retire_from_plan", { id: arc, reason: "not a capability" });
      assert.equal(wrong.isError, true);
      assert.equal((await library.arcView(arc))?.arc.id, arc, "the arc is not retired");

      const link = idOf(await agent.call("plan_capability", { story: (await library.projectTree()).stories[0]!.id, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: capability }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Tidy", objective: "Tidy the plan", body: "Retire what is overtaken" }));
      const claimed = await agent.call("claim", { increment, reason: "tidying" });
      assert.equal(claimed.isError, false, claimed.text);
      const unlinked = await agent.call("retire_from_plan", { id: edge, reason: "the link reads the form some other way" });
      assert.match(unlinked.text, new RegExp(`^Retired edge .*\\(${edge}\\)`), unlinked.text);
      assert.equal((await library.projectTree()).stories[0]?.edges, undefined, "the edge is gone from the live plan");
      const released = await agent.call("release", { increment });
      assert.equal(released.isError, false, released.text);
      await uncover(link);
      await agent.call("retire_from_plan", { id: link, reason: "folded into the sign-up page" });

      await uncover(capability);
      assert.equal((await agent.call("retire_from_plan", { id: capability, reason: "folded into the sign-up page" })).isError, false);
      assert.deepEqual((await library.projectTree()).stories[0]?.capabilities, []);
    });
  });
});

test("10.3 it raises a question on an arc and holds an increment on it, which a claim then finds waiting on the owner; it settles the question with his answer, which releases the increment, naming it; retiring a held question releases the increments held on it, naming them, and a record that is not a question is refused", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const park = async (title: string) => idOf(await agent.call("park_increment", { arc, title, objective: `Build ${title}`, body: `${title}, red then green` }));
      const welcome = await park("Welcome email");
      const asked = { arc, title: "Which mailer?", stakes: "Cost and deliverability", statement: "Send through Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" };
      const question = idOf(await agent.call("raise_question", { ...asked, holds: [welcome] }));
      assert.deepEqual(await library.heldOnQuestion(welcome), [question]);

      const refused = await agent.call("claim", { increment: welcome, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /waiting on the owner/);

      const settled = await agent.call("settle_question", { question, answer: "Mailgun: its API is the simplest" });
      assert.equal(settled.isError, false, settled.text);
      assert.match(settled.text, new RegExp(`Released "Welcome email" \\(${welcome}\\)`));
      assert.deepEqual(settled.data.released, [{ id: welcome, title: "Welcome email" }]);
      assert.equal((await library.arcView(arc))?.questions.find((one) => one.id === question)?.fields.answer, "Mailgun: its API is the simplest");
      assert.deepEqual(await library.heldOnQuestion(welcome), [], "his answer released it");
      assert.equal((await agent.call("claim", { increment: welcome, reason: "driving it" })).isError, false);

      const receipt = await park("Receipt email");
      const wrong = idOf(await agent.call("raise_question", { ...asked, title: "Asked in error", holds: [receipt] }));
      assert.deepEqual(await library.heldOnQuestion(receipt), [wrong]);
      const retired = await agent.call("retire_question", { question: wrong, reason: "asked in error" });
      assert.equal(retired.isError, false, retired.text);
      assert.match(retired.text, new RegExp(`Released ${receipt}`));
      assert.deepEqual(retired.data.released, [receipt]);
      assert.equal((await library.arcView(arc))?.questions.some((one) => one.id === wrong), false, "retired");
      assert.deepEqual(await library.heldOnQuestion(receipt), [], "no longer held");
      assert.equal((await agent.call("claim", { increment: receipt, reason: "driving it" })).isError, false);

      const notAQuestion = await agent.call("retire_question", { question: welcome, reason: "asked in error" });
      assert.equal(notAQuestion.isError, true);
      assert.match(notAQuestion.text, /not a question/);
    });
  });
});

test("11.8 present_question marks a question as being put to the owner by the calling session; another live session is refused, naming it, and open flags it; done frees it, and a settled question is refused", async () => {
  await withProject(async ({ folder, log, project }) => {
    for (const session of ["claude-a", "claude-b"]) await log.append(project, { session, harness: "claude-code", source: "hook", kind: "session-started" });
    await withAgent(folder, claudeCode("claude-a"), async (a) => {
      await withAgent(folder, claudeCode("claude-b"), async (b) => {
        const { arc } = await planned(a);
        const question = idOf(await a.call("raise_question", { arc, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" }));

        const presented = await a.call("present_question", { question });
        assert.equal(presented.isError, false, presented.text);
        const refused = await b.call("present_question", { question });
        assert.equal(refused.isError, true);
        assert.match(refused.text, /claude-a/, "it names the session putting it to the owner");
        const opened = await b.call("open", { id: question });
        assert.match(opened.text, /Being put to the owner by Claude Code session claude-a/);

        const done = await a.call("present_question", { question, done: true });
        assert.equal(done.isError, false, done.text);
        assert.doesNotMatch((await b.call("open", { id: question })).text, /Being put to the owner/);
        assert.equal((await b.call("present_question", { question })).isError, false, "free once A is done");

        await a.call("settle_question", { question, answer: "Mailgun" });
        const settled = await a.call("present_question", { question });
        assert.equal(settled.isError, true);
        assert.match(settled.text, /settled/);
      });
    });
  });
});

test("10.11 park_increment parks an increment born held on a question raised first, so a claim finds it waiting on the owner from the moment it is parked", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const question = idOf(await agent.call("raise_question", { arc, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" }));
      const welcome = idOf(await agent.call("park_increment", { arc, title: "Welcome email", objective: "Send it", body: "Red then green", held_on: [question] }));
      assert.deepEqual(await library.heldOnQuestion(welcome), [question]);
      const refused = await agent.call("claim", { increment: welcome, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /waiting on the owner/);
    });
  });
});

test("10.12 park_increment parks an increment born waiting on another increment, so a claim on it is refused naming its blocker until that lands; a blocker that is not a live increment is refused with nothing parked", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const mailer = idOf(await agent.call("park_increment", { arc, title: "Mailer", objective: "Send mail", body: "Red then green" }));
      const welcome = idOf(await agent.call("park_increment", { arc, title: "Welcome email", objective: "Send it", body: "Red then green", waits_on: [{ increment: mailer, reason: "sends through it" }] }));
      assert.deepEqual(await library.waitHolds(welcome), [{ on: mailer, reason: "sends through it", forGood: false }]);
      const refused = await agent.call("claim", { increment: welcome, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, new RegExp(`waits on ${mailer} \\(sends through it\\)`));

      const before = (await library.arcView(arc))?.increments.length;
      const broken = await agent.call("park_increment", { arc, title: "Bounces", objective: "Handle them", body: "Red then green", waits_on: [{ increment: arc, reason: "?" }] });
      assert.equal(broken.isError, true);
      assert.equal((await library.arcView(arc))?.increments.length, before, "nothing parked");
    });
  });
});

test("10.17 park_increment parks an increment born waiting for the owner with its note, why and any rank, so a claim on it is refused until the wait is cleared", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const parking = new Date().toISOString();
      const install = idOf(await agent.call("park_increment", { arc, title: "Real install", objective: "Install it", body: "Run it on the old laptop", wait_for_owner: "power on the old laptop", wait_for_owner_why: "it unblocks the work", wait_for_owner_rank: 3 }));
      const stamp = String((await library.waitsFor(install))[0]?.reviewed);
      assert.match(stamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, `stamped with the instant of the write, not only its day: ${stamp}`);
      assert.ok(stamp >= parking && stamp <= new Date().toISOString(), `${stamp} is the instant of the write, at or after ${parking}`);
      assert.deepEqual(await library.waitsFor(install), [{ releaser: "owner", note: "power on the old laptop", why: "it unblocks the work", rank: 3, reviewed: stamp, holds: true }]);
      const unjustified = await agent.call("park_increment", { arc, title: "Sign in", objective: "Sign in", body: "Sign in", wait_for_owner: "sign in" });
      assert.equal(unjustified.isError, true, "an owner action is parked with its why");
      assert.match(unjustified.text, /needs a why/);
      const refused = await agent.call("claim", { increment: install, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /power on the old laptop/);

      assert.equal((await agent.call("clear_wait", { waiter: install, for: "owner", reason: "he ran the install" })).isError, false);
      const claimed = await agent.call("claim", { increment: install, reason: "driving it" });
      assert.equal(claimed.isError, false, claimed.text);
    });
  });
});

test("10.7 raising a question held on an increment the session holds, or a wait for the owner on it, releases its claims on it and the capabilities it took for it, and says so; claims on other work stand, and a question on another arc releases nothing (ADR-0944 D4)", async () => {
  await withProject(async ({ folder, library, log, project }) => {
    await withAgent(folder, claudeCode("asking"), async (agent) => {
      const { story, arc, capability } = await planned(agent);
      const other = idOf(await agent.call("plan_capability", { story, title: "Password reset", ...FOUNDED }));
      const elsewhere = idOf(await agent.call("plan_arc", { title: "Launch v2", intent: "Ship more", end_state: "More ships", stories: [story] }));
      const park = async (title: string) => idOf(await agent.call("park_increment", { arc, title, objective: `Build ${title}`, body: `${title}, red then green` }));
      const welcome = await park("Welcome email");
      const install = await park("Installer");
      const held = async () => (await readClaims(log, project)).map((one) => one.capability ?? one.increment).sort();
      for (const [kind, id] of [["capability", other], ["increment", welcome], ["capability", capability], ["increment", install]] as const) {
        assert.equal((await agent.call("claim", { [kind]: id, reason: "building it" })).isError, false);
      }
      const asked = { title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" };

      const away = await agent.call("raise_question", { ...asked, arc: elsewhere, holds: [welcome] });
      assert.equal(away.isError, false, away.text);
      assert.deepEqual(away.data?.released, [], "a question on another arc releases nothing");
      assert.deepEqual(await held(), [capability, other, welcome, install].sort());

      const raised = await agent.call("raise_question", { ...asked, arc, holds: [welcome] });
      assert.equal(raised.isError, false, raised.text);
      assert.deepEqual(raised.data?.released, [welcome, capability]);
      assert.match(raised.text, new RegExp(`Released your claims on ${welcome}, ${capability}`));
      assert.deepEqual(await held(), [other, install].sort(), "claims on other work stand");
      const refused = await agent.call("claim", { increment: welcome, reason: "back to it" });
      assert.match(refused.text, /waiting on the owner/, "it reads held on the owner, with no claim");

      const waited = await agent.call("set_wait", { waiter: install, for: "owner", note: "run the installer on the old laptop", why: "it unblocks the work" });
      assert.deepEqual(waited.data?.released, [install]);
      assert.match(waited.text, new RegExp(`Released your claims on ${install}`));
      assert.deepEqual(await held(), [other]);
      assert.equal(((await library.get(install))?.fields as { status?: string } | undefined)?.status, "proposal", "nobody's work in progress");
    });
  });
});

test("6.17 another story registers its tools on this server, sharing routing, the session log and its instructions", async () => {
  await withProject(async ({ folder, library, log, project }) => {
    const decision = await library.recordDecision({ title: "One mailer", text: "Use Mailgun", status: "accepted" });
    const extension: ToolExtension = {
      instructions: "Use `librarian_worklist` to see what needs the librarian's attention.",
      registerTools(define) {
        define("librarian_worklist", "Read the librarian's worklist", z.object({}), async (_args, call) => ({
          text: "The librarian's worklist.", data: { worklist: await worklist(call.library, {}) },
        }));
      },
    };
    await withAgent(folder, claudeCode("librarian-reader", { extensions: [extension] }), async (agent) => {
      assert.deepEqual(await agent.tools(), [...TOOLS, "librarian_worklist"].sort());
      const result = await agent.call("librarian_worklist");
      assert.equal(result.isError, false, result.text);
      assert.deepEqual(result.data.worklist, await worklist(library, {}));
      assert.ok(JSON.stringify(result.data.worklist).includes(decision.id));
      const calls = (await log.since(project, 0)).lines.filter((line) => line.kind === "tool-called");
      assert.deepEqual(calls.map((line) => [line.session, line.kind === "tool-called" && line.tool]), [["librarian-reader", "librarian_worklist"]]);
      const instructions = agent.instructions()!;
      assert.ok(instructions.includes(extension.instructions!));
      assert.deepEqual([...new Set([...instructions.matchAll(/`([^`]+)`/g)].map(([, name]) => name!))].sort(), (await agent.tools()).filter((tool) => tool !== "hook_event" && tool !== "heartbeat" && tool !== "lane_messages"));
      assert.ok(cardWords(instructions) <= CARD_WORD_BUDGET);
    });
  });
});

test("6.18 another story supplies land's next line only when needed; a refused landing asks for none", async () => {
  await withProject(async ({ folder, library }) => {
    const story = await library.addStory({ title: "Signup" });
    const capability = await library.addCapability({ story: story.id, title: "Email form" });
    const { cursor: since } = await library.changesSince(0);
    let calls = 0;
    let unavailable = false;
    const extension: ToolExtension = {
      async landNext(id, call) {
        calls++;
        assert.equal(id, capability.id);
        assert.equal(call.writer.actor, "session:builder");
        if (unavailable) throw new Error("The librarian is unavailable");
        return (await roundDue(call.library, { since })).rest ? "run the librarian's pass" : undefined;
      },
    };
    await withAgent(folder, claudeCode("builder", { extensions: [extension] }), async (agent) => {
      const quiet = await agent.call("land", { capability: capability.id });
      assert.equal(quiet.data.landed, true);
      assert.doesNotMatch(quiet.text, /Next:/);
      await agent.call("write_note", { kind: "definition", term: "Sender", meaning: "The mail domain" });
      const due = await agent.call("land", { capability: capability.id });
      assert.equal(due.data.landed, true);
      assert.ok(due.text.endsWith("Next: run the librarian's pass"), due.text);
      assert.deepEqual(due.data.next, ["run the librarian's pass"]);
      const refused = await agent.call("land", { capability: "missing" });
      assert.equal(refused.isError, true);
      assert.doesNotMatch(refused.text, /Next:/);
      assert.equal(calls, 2, "only successful landings ask for the next step");
      unavailable = true;
      const landed = await agent.call("land", { capability: capability.id });
      assert.equal(landed.isError, false, "a follow-up failure cannot turn a recorded landing into a refusal");
      assert.equal(landed.data.landed, true);
      assert.match(landed.text, /next step.*unavailable/i);
    });
  });
});

test("6.16 every library write from a tool names the calling session, including compound writes, claims, and a session changed by the harness", async () => {
  await withProject(async ({ folder, library, log, project }) => {
    await withAgent(folder, claudeCode("claude-writer"), async (agent) => {
      const write = async (tool: string, args: Record<string, unknown>, count = 1) => {
        const since = (await library.history()).at(-1)?.seq ?? 0;
        const answer = await agent.call(tool, args);
        assert.equal(answer.isError, false, answer.text);
        const history = await library.history({ since });
        assert.equal(history.length, count, `${tool} wrote ${count} records`);
        for (const entry of history) assert.equal(entry.actor, "session:claude-writer", `${tool}: ${entry.type} ${entry.action}`);
        return String(answer.data.id ?? "");
      };
      const story = await write("plan_story", { title: "Signup", ...FOUNDED }, 2);
      const capability = await write("plan_capability", { story, title: "Email", ...FOUNDED }, 2);
      const contract = await write("plan_contract", { capability, title: "Validates email" });
      const arc = await write("plan_arc", { title: "Launch", intent: "Ship signup", end_state: "Visitors join" });
      for (const id of [story, capability, contract, arc]) await write("edit_plan", { id, description: "Corrected" });
      const increment = await write("park_increment", { arc, title: "Form", objective: "Build it", body: "Red then green" });
      await write("claim", { increment, reason: "driving it" });
      for (const parked of [true, false]) await write("park_arc", { arc, parked });
      const blocker = await write("park_increment", { arc, title: "Mailer", objective: "Send mail", body: "Connect it" });
      await write("set_wait", { waiter: increment, on: blocker, reason: "Needs mail" });
      await write("clear_wait", { waiter: increment, on: blocker, reason: "the blocker is no longer needed" });
      const questionArgs = { arc, title: "Mailer?", stakes: "Delivery", statement: "Which?", context: "Signup", options: "Mailgun or SES" };
      const question = await write("raise_question", { ...questionArgs, holds: [increment] }, 3);
      await write("correct_question", { question, stakes: "Cost and deliverability" });
      await write("settle_question", { question, answer: "Mailgun" }, 2);
      const mistaken = await write("raise_question", questionArgs);
      await write("retire_question", { question: mistaken, reason: "Already asked" });
      await write("close_increment", { increment, disposition: "landed", pr: "#82" });
      await write("park_increment", { arc, title: "Already done", objective: "Done", body: "Finished", outcome: { disposition: "landed", pr: "#83" } });
      for (const result of ["red", "green"]) await write("report", { contract, result });
      for (const fields of [{ kind: "definition", term: "Delivery", meaning: "Verify the sender" }, { kind: "decision", title: "Mailgun", text: "One mailer" }, { kind: "definition", term: "Sender", meaning: "The mail domain" }]) {
        const id = await write("write_note", fields);
        await write("correct_note", { id, ...(fields.kind === "definition" ? { meaning: "The verified domain" } : { text: "Verify the domain" }) });
      }
      const friction = await write("record_friction", { title: "Slow mail", description: "Delay", statement: "Timeout", evidence: "src/mail.ts: Error", impact: "Delayed signup" });
      await write("reinforce", { friction, evidence: "#82: Timeout again" });
      await write("record_resteer", { title: "Simpler", description: "Less UI", doing: "Many fields", redirect: "Just email", evidence: '"Use just email"', disposition: "taste", "judged-by": "owner" });
      for (const cover of await library.frontCovers(capability)) await library.editNote(cover.id, { frontCoverOf: story });
      for (const id of [contract, capability]) await write("retire_from_plan", { id, reason: "Replaced" });

      await log.append(project, { session: "after-clear", harness: "claude-code", source: "hook", kind: "tool-requested", tool: "write_note", call: "new-window", agent: "orchestrator" });
      const afterClear = idOf(await agent.call("write_note", { kind: "definition", term: "Delivery", meaning: "New window" }, { "claudecode/toolUseId": "new-window" }));
      assert.equal((await library.history({ id: afterClear }))[0]?.actor, "session:after-clear");
      await write("write_note", { kind: "definition", term: "Delivery", meaning: "No hook saw this call" });
      const before = await library.history();
      assert.equal((await agent.call("reinforce", { friction, evidence: "Still annoying" })).isError, true);
      assert.deepEqual(await library.history(), before, "a refusal cannot invent an attributed write");
      for (const invalid of ["increment_missing", story]) {
        const refused = await agent.call("raise_question", { ...questionArgs, holds: [blocker, invalid] });
        assert.equal(refused.isError, true, "a missing increment or a different record kind is refused");
        assert.ok(refused.text.includes(invalid), refused.text);
        assert.deepEqual(await library.history(), before, "a refused question cannot leave its question or an earlier hold behind");
      }
    });
    await withAgent(folder, codex("codex-writer"), async (agent) => {
      for (const session of ["codex-writer", "codex-next"]) {
        const id = idOf(await agent.call("write_note", { kind: "definition", term: "Delivery", meaning: session }, { sessionId: session, threadId: "subagent-thread" }));
        assert.equal((await library.history({ id }))[0]?.actor, `session:${session}`, "the session owns the write, including its subagent's");
      }
    });
  });
});

test("11.2 it makes a workspace for an increment: a worktree on a fresh branch from origin's main, where Claude Code keeps its own, with the claim held by the calling session and the way into it named; for work another session holds it gets a readable refusal naming the holder", async () => {
  await withProject(async ({ folder, project, log }) => {
    const origin = path.join(path.dirname(folder), "origin.git");
    git(path.dirname(folder), "init", "--bare", "-b", "main", origin);
    git(folder, "init", "-b", "main");
    git(folder, "add", ".");
    git(folder, "commit", "-m", "first");
    git(folder, "remote", "add", "origin", origin);
    git(folder, "push", "origin", "main");
    const asked: string[] = [];
    const merges = { allOpenPulls: async (asking: string) => { asked.push(asking); return new Map(); } };
    await withAgent(folder, claudeCode("claude-1", { merges }), async (agent) => {
      const { arc } = await planned(agent);
      const park = async (title: string) => idOf(await agent.call("park_increment", { arc, title, objective: `Build ${title}`, body: `${title}, red then green` }));
      const form = await park("Email form");

      const made = await agent.call("make_workspace", { increment: form, reason: "building the email form" });
      assert.deepEqual(asked, [folder], "the open pull requests are asked of the server's merge seam, in the project folder, once");

      assert.equal(made.isError, false, made.text);
      const { folder: workspace, branch } = made.data as { folder: string; branch: string };
      assert.equal(path.dirname(workspace), path.join(folder, ".claude", "worktrees"));
      assert.equal(git(workspace, "rev-parse", "--abbrev-ref", "HEAD").trim(), branch);
      assert.ok(made.text.includes(workspace) && made.text.includes("EnterWorktree"), made.text);
      assert.deepEqual(
        (await readClaims(log, project)).map(({ increment, session, branch }) => ({ increment, session, branch })),
        [{ increment: form, session: "claude-1", branch }],
      );
    });
    await withAgent(folder, codex("codex-1", { merges }), async (agent) => {
      const [held] = (await readClaims(log, project)).map((claim) => claim.increment!);
      const refused = await agent.call("make_workspace", { increment: held, reason: "me too" });
      assert.equal(refused.isError, true);
      assert.ok(refused.text.includes("claude-1"), refused.text);
    });
  });
});

test("6.34 a call a hook saw works in the worktree that hook ran in, so a claim it takes carries that worktree's branch; a call no hook saw, or one whose hook ran in another project, works in the server's own folder", async () => {
  await withProject(async ({ folder, project, log }) => {
    git(folder, "init", "-b", "main");
    git(folder, "add", ".");
    git(folder, "commit", "-m", "first");
    const worktree = path.join(folder, ".claude", "worktrees", "form");
    git(folder, "worktree", "add", "-q", "-b", "claude/form", worktree);
    const elsewhere = path.join(path.dirname(folder), "other");
    mkdirSync(elsewhere);
    writeMarker(elsewhere, `${JSON.stringify({ project: uniqueProjectName() })}\n`);
    git(elsewhere, "init", "-b", "theirs");
    const hook = { session: "claude-1", harness: "claude-code", source: "hook", kind: "tool-requested", tool: "claim", agent: "orchestrator" } as const;
    await log.append(project, { ...hook, folder: worktree, call: "toolu_in_worktree" });
    await log.append(project, { ...hook, folder: elsewhere, call: "toolu_elsewhere" });
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story, capability } = await planned(agent);
      const capabilityTitled = async (title: string) => idOf(await agent.call("plan_capability", { story, title, ...FOUNDED }));
      const [unseen, foreign] = [await capabilityTitled("Welcome mail"), await capabilityTitled("Password reset")];

      for (const [id, call] of [[capability, "toolu_in_worktree"], [unseen, undefined], [foreign, "toolu_elsewhere"]] as const) {
        const claimed = await agent.call("claim", { capability: id, reason: "building it" }, call === undefined ? undefined : { "claudecode/toolUseId": call });
        assert.equal(claimed.isError, false, claimed.text);
      }
      const branchOf = async (id: string) => (await readClaims(log, project)).find((claim) => claim.capability === id)?.branch;
      assert.equal(await branchOf(capability), "claude/form", "the worktree's branch, which its merge ends");
      assert.equal(await branchOf(unseen), "main", "no hook saw it: the server's own folder");
      assert.equal(await branchOf(foreign), "main", "a folder of another project is never worked in");
    });
  });
});

test("ADR-0650 writes proper artifact kinds, a quality control check among them, with default filing and refuses harness memory without writing", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("artifact-writer"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Mail", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Sender", ...FOUNDED }));
      await agent.call("claim", { capability, reason: "Build the sender" });
      const [cover] = await library.frontCovers(capability);
      const fields = { title: "Verify senders", description: "Check the sending domain", statement: "Verify before sending", why: "Mail must arrive", howToApply: "Verify the domain before enabling delivery" };
      const id = idOf(await agent.call("write_note", { kind: "principle", fields }));
      assert.deepEqual((await library.get(id))?.fields, { ...fields, links: [cover!.id] });
      const check = { title: "Senders verified", description: "A change that sends mail", question: "Does every new sender verify its domain first?", enforces: [id] };
      const checkId = idOf(await agent.call("write_note", { kind: "check", fields: check }));
      assert.deepEqual((await library.get(checkId))?.fields, { ...check, links: [cover!.id] });
      const before = await library.history();
      const refused = await agent.call("write_note", { kind: "memory", text: "Remember this" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /memory.*harness.*artifact/i);
      assert.deepEqual(await library.history(), before);
    });
  });
});


test("11.2 Codex gets app creation arguments then attaches the returned worktree through the tools, with readable refusals", async () => {
  await withProject(async ({ folder, project, log }) => {
    const origin = path.join(path.dirname(folder), "origin.git");
    git(path.dirname(folder), "init", "--bare", "-b", "main", origin);
    git(folder, "init", "-b", "main");
    git(folder, "add", ".");
    git(folder, "commit", "-m", "first");
    git(folder, "remote", "add", "origin", origin);
    git(folder, "push", "origin", "main");
    await withAgent(folder, codex("codex-app"), async (agent) => {
      const { arc } = await planned(agent);
      const increment = idOf(await agent.call("park_increment", { arc, title: "Form", objective: "Build form", body: "Red then green" }));
      const prepared = await agent.call("make_workspace", { increment, reason: "build form" });
      assert.equal(prepared.isError, false, prepared.text);
      assert.equal(prepared.data.status, "prepared");
      const { ref, name } = prepared.data as { ref: string; name: string };
      assert.equal(ref, git(folder, "rev-parse", "HEAD").trim());
      assert.match(prepared.text, /create_worktree/);
      assert.match(prepared.text, /attach_workspace/);
      assert.ok(prepared.text.includes(`git worktree add --detach <folder> ${ref}`), prepared.text);
      assert.doesNotMatch(prepared.text, /desktop app/);
      assert.deepEqual(await readClaims(log, project), []);
      const returnedFolder = path.join(path.dirname(folder), "app returned");
      git(folder, "worktree", "add", "--detach", returnedFolder, ref);
      const refused = await agent.call("attach_workspace", { increment, reason: "build form", ref, name, folder });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /kept|untouched/);
      const attached = await agent.call("attach_workspace", { increment, reason: "build form", ref, name, folder: returnedFolder });
      assert.equal(attached.isError, false, attached.text);
      assert.equal(attached.data.folder, returnedFolder);
      assert.equal(attached.data.branch, `codex/${name}`);
      assert.equal((await readClaims(log, project))[0]?.session, "codex-app");
      assert.equal((await readClaims(log, project))[0]?.branch, attached.data.branch);
      assert.ok(attached.text.includes(returnedFolder));
    });
  });
});

test("11.2 a Claude Code session attaches the linked worktree it is in through the tool, on that worktree's branch, with no ref or name", async () => {
  await withProject(async ({ folder, project, log }) => {
    git(folder, "init", "-b", "main");
    git(folder, "add", ".");
    git(folder, "commit", "-m", "first");
    const ownFolder = path.join(path.dirname(folder), "desktop worktree");
    git(folder, "worktree", "add", "-b", "claude/desktop-own", ownFolder);
    await withAgent(folder, claudeCode("claude-desktop"), async (agent) => {
      const { arc } = await planned(agent);
      const increment = idOf(await agent.call("park_increment", { arc, title: "Form", objective: "Build form", body: "Red then green" }));
      const attached = await agent.call("attach_workspace", { increment, reason: "build form", folder: ownFolder });
      assert.equal(attached.isError, false, attached.text);
      assert.equal(attached.data.branch, "claude/desktop-own");
      assert.deepEqual(
        (await readClaims(log, project)).map(({ increment, session, branch }) => ({ increment, session, branch })),
        [{ increment, session: "claude-desktop", branch: "claude/desktop-own" }],
      );
    });
  });
});

test("13.6 search_notes answers with the library's ranked search (capability 14), at most `limit`, and says why when it fell back to words", async () => {
  await withProject(async ({ folder, library }) => {
    for (const n of [1, 2, 3]) await library.defineTerm({ term: `Mailer ${n}`, meaning: "The mailer needs a verified sender domain." });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const answer = await agent.call("search_notes", { query: "mailer", limit: 2 });

      assert.match(answer.text, /ranked by words: the embedding model is switched off/);
      assert.equal(answer.text.match(/"Mailer \d"/g)?.length, 2);
    });
  });
});

test("13.4 search_notes finds a story, a capability and a contract by their own words, each labelled by its type, as `storytree library search` does", async () => {
  await withProject(async ({ folder, library }) => {
    const story = await library.addStory({ title: "Visitor can sign up", description: "A visitor leaves a postcode" });
    const capability = await library.addCapability({ title: "Postcode form", story: story.id, description: "Takes a postcode" });
    const contract = await library.addContract({ title: "Rejects a postcode with letters only", capability: capability.id, description: "A bad postcode is refused" });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const answer = await agent.call("search_notes", { query: "postcode" });

      assert.deepEqual(
        (answer.data.notes as { id: string; kind: string; spine: string; firstLine: string }[]).map(({ id, kind, spine, firstLine }) => ({ id, kind, spine, firstLine })).sort((a, b) => a.kind.localeCompare(b.kind)),
        [
          { id: capability.id, kind: "capability", spine: "1 · Postcode form", firstLine: "Takes a postcode" },
          { id: contract.id, kind: "contract", spine: "1.1 · Rejects a postcode with letters only", firstLine: "A bad postcode is refused" },
          { id: story.id, kind: "story", spine: "Visitor can sign up", firstLine: "A visitor leaves a postcode" },
        ],
      );
      assert.match(answer.text, /"1\.1 · Rejects a postcode with letters only" \(contract_\w+\): A bad postcode is refused/);
    });
  });
});

test("10.4 correct_question corrects an open question's wording in place: only the fields given change and it keeps its id; a settled question keeps its words and answer, and a missing question or no words get a readable refusal", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const asked = { arc, title: "Which mailer?", stakes: "Cost", statement: "Send through Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" };
      const question = idOf(await agent.call("raise_question", asked));
      const wordsOf = async (id: string) => (await library.arcView(arc))?.questions.find((one) => one.id === id)?.fields;

      const corrected = await agent.call("correct_question", { question, stakes: "Cost and deliverability", recommendation: "Mailgun" });
      assert.equal(corrected.isError, false, corrected.text);
      assert.equal(corrected.data.id, question);
      const words = await wordsOf(question);
      assert.deepEqual([words?.title, words?.stakes, words?.statement, words?.recommendation], ["Which mailer?", "Cost and deliverability", "Send through Mailgun or SES?", "Mailgun"]);

      const nothing = await agent.call("correct_question", { question });
      assert.equal(nothing.isError, true);
      assert.match(nothing.text, /Give the words to change/);

      const missing = await agent.call("correct_question", { question: "question_000000000000", title: "Anything" });
      assert.equal(missing.isError, true);
      assert.match(missing.text, /no question question_000000000000/);

      await agent.call("settle_question", { question, answer: "Mailgun" });
      const settled = await agent.call("correct_question", { question, title: "Which mail provider?" });
      assert.equal(settled.isError, true);
      assert.match(settled.text, /settled/);
      assert.deepEqual([(await wordsOf(question))?.title, (await wordsOf(question))?.answer], ["Which mailer?", "Mailgun"]);
    });
  });
});

test("10.22 correct_question records on a settled question the capabilities the owner's answer leaves unbuilt; an open question gets a readable refusal, recording none", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, capability } = await planned(agent);
      const question = idOf(await agent.call("raise_question", { arc, title: "Build the form?", stakes: "Sign-up", statement: "Build it now?", context: "It waits", options: "A. Build it. B. Leave it unbuilt." }));
      const unbuiltOf = async () => (await library.arcView(arc))?.questions.find((one) => one.id === question)?.fields.unbuilt;

      const open = await agent.call("correct_question", { question, unbuilt: [capability] });
      assert.equal(open.isError, true);
      assert.match(open.text, /open/);
      assert.equal(await unbuiltOf(), undefined);

      await agent.call("settle_question", { question, answer: "Leave it unbuilt" });
      const recorded = await agent.call("correct_question", { question, unbuilt: [capability] });
      assert.equal(recorded.isError, false, recorded.text);
      assert.deepEqual(await unbuiltOf(), [capability]);
    });
  });
});

test("10.20 raise_question links the records it is given as the question's evidence, beside those its words name; a link to the plan or an arc is refused readably, raising nothing", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const research = await library.recordDecision({ status: "accepted", title: "Mailgun's API is the simplest", text: "Measured." });
      const asked = { arc, title: "Which mailer?", stakes: "Cost", statement: "Send through Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" };
      const question = idOf(await agent.call("raise_question", { ...asked, links: [research.id] }));
      assert.deepEqual(((await library.get(question))?.fields as { links?: string[] } | undefined)?.links, [research.id]);

      const before = (await library.arcView(arc))?.questions.length;
      const refused = await agent.call("raise_question", { ...asked, links: [arc] });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /arc/);
      assert.equal((await library.arcView(arc))?.questions.length, before, "nothing was raised");
    });
  });
});

test("13.5 open on a contract shows it whole: its title, its description and the capability it belongs to; open on a question reads it whole with the increments held on it; an arc is still refused readably", async () => {
  await withProject(async ({ folder, library }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ title: "Postcode form", story: story.id });
    const contract = await library.addContract({ title: "Rejects a postcode with letters only", capability: capability.id, description: "A bad postcode is refused" });
    const arc = await library.createArc({ title: "Signup release", intent: "Ship signup", endState: "Signup live" });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const opened = await agent.call("open", { id: contract.id });

      assert.equal(opened.isError, false);
      assert.match(opened.text, /Contract "1\.1 · Rejects a postcode with letters only" \(contract_\w+\):\nA bad postcode is refused/);
      assert.match(opened.text, new RegExp(`Capability "1 · Postcode form" \\(${capability.id}\\)`));
      assert.deepEqual(opened.data.contract, { id: contract.id, title: "1.1 · Rejects a postcode with letters only", description: "A bad postcode is refused", capability: { id: capability.id, title: "1 · Postcode form" } });

      const held = await library.addIncrement({ arc: arc.id, title: "Signup email", objective: "Send it", body: "Red then green" });
      const question = await library.raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Cost and deliverability", statement: "Send through Mailgun or SES?", context: "Both work here", options: "Mailgun; SES", recommendation: "Mailgun" });
      await library.editIncrement(held.id, { heldOn: [question.id] });
      const read = await agent.call("open", { id: question.id });
      assert.equal(read.isError, false, read.text);
      assert.match(read.text, new RegExp(`Question "Which mailer\\?" \\(${question.id}\\)`));
      for (const words of [/Cost and deliverability/, /Send through Mailgun or SES\?/, /Both work here/, /Mailgun; SES/, /Recommendation: Mailgun/, new RegExp(`Holding: ${held.id}`), new RegExp(`On ${arc.id}, open`)]) assert.match(read.text, words);
      assert.deepEqual((read.data.question as { holding: string[] }).holding, [held.id]);

      const refused = await agent.call("open", { id: arc.id });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /is an arc/);
    });
  });
});

test("10.5 move_increment moves open work with its claim and completed history with its outcome; open work into a closed arc, missing arcs and missing increments are refused", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const target = idOf(await agent.call("plan_arc", { title: "Launch v2", intent: "Ship more", end_state: "More visitors" }));
      const ids = async (on: string) => (await library.arcView(on))?.increments.map((one) => one.id) ?? [];
      const increment = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Red then green" }));

      const moved = await agent.call("move_increment", { increment, to: target, reason: "belongs to v2" });
      assert.equal(moved.isError, false, moved.text);
      assert.ok((await ids(target)).includes(increment), "the target arc lists it");
      assert.ok(!(await ids(arc)).includes(increment), "the old arc no longer does");
      const last = (await library.history({ id: increment })).at(-1);
      assert.equal(last?.actor, "session:claude-1");
      assert.equal(last?.reason, "belongs to v2");

      const closedArc = idOf(await agent.call("plan_arc", { title: "Done", intent: "Was done", end_state: "Done" }));
      await agent.call("park_increment", { arc: closedArc, title: "Old", objective: "Done", body: "Done", outcome: { disposition: "landed", pr: "#1" } });
      const done = idOf(await agent.call("park_increment", { arc: target, title: "Shipped", objective: "Done", body: "Done", outcome: { disposition: "landed", pr: "#2" } }));
      const historyMove = await agent.call("move_increment", { increment: done, to: closedArc, reason: "separate the completed phase" });
      assert.equal(historyMove.isError, false, historyMove.text);
      const completed = (await library.arcView(closedArc))?.increments.find(({ id }) => id === done);
      assert.equal(completed?.fields.status, "closed");
      assert.equal(completed?.fields.outcome?.pr, "#2");
      for (const [args, why] of [
        [{ increment, to: closedArc, reason: "r" }, "a closed arc"],
        [{ increment, to: "arc_000000000000", reason: "r" }, "a missing arc"],
        [{ increment: "increment_000000000000", to: arc, reason: "r" }, "a missing increment"],
      ] as const) {
        const refused = await agent.call("move_increment", args);
        assert.equal(refused.isError, true, `${why} is refused: ${refused.text}`);
      }
      assert.ok((await ids(target)).includes(increment) && !(await ids(target)).includes(done), "only completed history moved");
    });
  });
});

test("10.16 move_question moves an open question to another arc, parked included, keeping its id and holders; a closed arc, a settled question and a missing one are refused", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const target = idOf(await agent.call("plan_arc", { title: "Mailer", intent: "Pick a mailer", end_state: "Mail goes out" }));
      await agent.call("park_arc", { arc: target, parked: true });
      const welcome = idOf(await agent.call("park_increment", { arc, title: "Welcome email", objective: "Build it", body: "Red then green" }));
      const asked = { arc, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" };
      const question = idOf(await agent.call("raise_question", { ...asked, holds: [welcome] }));

      const moved = await agent.call("move_question", { question, to: target, reason: "asked under the mailer arc" });
      assert.equal(moved.isError, false, moved.text);
      assert.equal(moved.data.id, question, "the same question");
      assert.equal(((await library.get(question))?.fields as { arc?: string }).arc, target, "on the parked arc");
      assert.deepEqual(await library.heldOnQuestion(welcome), [question], "its holders still wait on it");
      const last = (await library.history({ id: question })).at(-1);
      assert.equal(last?.actor, "session:claude-1");
      assert.equal(last?.reason, "asked under the mailer arc");

      const closedArc = idOf(await agent.call("plan_arc", { title: "Done", intent: "Was done", end_state: "Done" }));
      await agent.call("park_increment", { arc: closedArc, title: "Old", objective: "Done", body: "Done", outcome: { disposition: "landed", pr: "#1" } });
      const settled = idOf(await agent.call("raise_question", { ...asked, title: "Answered" }));
      await agent.call("settle_question", { question: settled, answer: "Mailgun" });
      for (const [args, why] of [
        [{ question, to: closedArc, reason: "r" }, "a closed arc"],
        [{ question: settled, to: target, reason: "r" }, "a settled question"],
        [{ question: "question_000000000000", to: arc, reason: "r" }, "a missing question"],
      ] as const) {
        const refused = await agent.call("move_question", args);
        assert.equal(refused.isError, true, `${why} is refused: ${refused.text}`);
      }
      assert.equal(((await library.get(question))?.fields as { arc?: string }).arc, target, "the refusals moved nothing");
    });
  });
});

test("10.8 add_remedies adds live friction to a parked increment's remedies, keeping those it had, so a tool route accepts it; friction that is not live, or no increment, is refused with nothing written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const friction = (title: string) => recordFriction(library, { title, description: "Delay", statement: "Timeout", evidence: "src/mail.ts: TimeoutError", impact: "Readers wait" });
      const first = await friction("Slow mail");
      const later = await friction("Slow mail again");
      const fix = (await library.addIncrement({ arc, title: "Retry mail", objective: "Retry", body: "Red then green", remedies: [first.id] })).id;

      const history = await library.history({ id: fix });
      for (const args of [{ increment: fix, frictions: ["friction_000000000000"] }, { increment: "increment_000000000000", frictions: [later.id] }]) {
        const refused = await agent.call("add_remedies", args);
        assert.equal(refused.isError, true, refused.text);
      }
      assert.deepEqual(await library.history({ id: fix }), history, "nothing was written");

      const added = await agent.call("add_remedies", { increment: fix, frictions: [later.id, first.id] });
      assert.equal(added.isError, false, added.text);
      assert.deepEqual(((await library.get(fix))?.fields as { remedies?: string[] } | undefined)?.remedies, [first.id, later.id]);
      assert.equal((await route(library, later.id, "tool", "Its fix is parked")).fields.route, "tool");
    });
  });
});

test("10.23 park_increment parks an increment with the live friction it remedies, so a tool route accepts that friction with no add_remedies call; friction that is not live is refused with nothing parked", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const slow = await recordFriction(library, { title: "Slow mail", description: "Delay", statement: "Timeout", evidence: "src/mail.ts: TimeoutError", impact: "Readers wait" });
      const parkedOn = async () => (await library.arcView(arc))?.increments.length;

      const before = await parkedOn();
      const refused = await agent.call("park_increment", { arc, title: "Retry mail", objective: "Retry", body: "Red then green", remedies: ["friction_000000000000"] });
      assert.equal(refused.isError, true, refused.text);
      assert.equal(await parkedOn(), before, "nothing was parked");

      const parked = await agent.call("park_increment", { arc, title: "Retry mail", objective: "Retry", body: "Red then green", remedies: [slow.id] });
      assert.equal(parked.isError, false, parked.text);
      assert.deepEqual(((await library.get(idOf(parked)))?.fields as { remedies?: string[] } | undefined)?.remedies, [slow.id]);
      assert.equal((await route(library, slow.id, "tool", "Its fix is parked")).fields.route, "tool");
    });
  });
});

test("10.9 park_increment takes an increment's capabilities and links, and edit_plan replaces either, or its objective and body, after parking; a story given as a capability is refused with nothing written (ADR-0949 D2)", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const fieldsOf = async (id: string) => (await library.get(id))?.fields as { capabilities?: string[]; links?: string[] };
      const parked = await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Red then green", links: [story] });
      assert.equal(parked.isError, false, parked.text);
      const increment = idOf(parked);
      assert.deepEqual([(await fieldsOf(increment)).capabilities, (await fieldsOf(increment)).links], [undefined, [story]], "parked with the list empty");

      const history = await library.history({ id: increment });
      const refused = await agent.call("edit_plan", { id: increment, capabilities: [story] });
      assert.equal(refused.isError, true, refused.text);
      assert.equal((await agent.call("park_increment", { arc, title: "Bad", objective: "Bad", body: "Bad", capabilities: [story] })).isError, true);
      assert.deepEqual(await library.history({ id: increment }), history, "nothing was written");

      const filled = await agent.call("edit_plan", { id: increment, capabilities: [capability] });
      assert.equal(filled.isError, false, filled.text);
      assert.deepEqual([(await fieldsOf(increment)).capabilities, (await fieldsOf(increment)).links], [[capability], [story]], "the claiming session fills it; the links stay");

      const broken = await agent.call("edit_plan", { id: increment, objective: "Build the email form", body: "1. Red test\n2. Green" });
      assert.equal(broken.isError, false, broken.text);
      const fields = (await library.get(increment))?.fields as { objective?: string; body?: string };
      assert.deepEqual([fields.objective, fields.body], ["Build the email form", "1. Red test\n2. Green"], "its breakdown is recorded after parking");
    });
  });
});

test("9.44 edit_plan takes an increment's remedies, replacing those it had, and an empty list leaves it remedying nothing", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const friction = (title: string) => recordFriction(library, { title, description: "Delay", statement: "Timeout", evidence: "src/mail.ts: TimeoutError", impact: "Readers wait" });
      const first = await friction("Slow mail");
      const later = await friction("Slow mail again");
      const fix = (await library.addIncrement({ arc, title: "Retry mail", objective: "Retry", body: "Red then green", remedies: [first.id] })).id;
      const remedies = async () => ((await library.get(fix))?.fields as { remedies?: string[] } | undefined)?.remedies ?? [];

      const replaced = await agent.call("edit_plan", { id: fix, remedies: [later.id] });
      assert.equal(replaced.isError, false, replaced.text);
      assert.deepEqual(await remedies(), [later.id], "the list given replaces the one it had");

      const emptied = await agent.call("edit_plan", { id: fix, remedies: [] });
      assert.equal(emptied.isError, false, emptied.text);
      assert.deepEqual(await remedies(), [], "an empty list removes the link");
    });
  });
});

test("9.47 · plan_story takes the folders a story's code lives in and the story carries them; edit_plan replaces a story's folders; a blank folder is refused with no story planned", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const fields = async (id: string) => (await library.get(id))?.fields as { title?: string; folders?: string[] } | undefined;
      const planned = await agent.call("plan_story", { title: "Checkout", folders: ["src/checkout", "."], ...FOUNDED });
      assert.equal(planned.isError, false, planned.text);
      const story = idOf(planned);
      assert.deepEqual((await fields(story))?.folders, ["src/checkout", "."]);

      const edited = await agent.call("edit_plan", { id: story, folders: ["tests"] });
      assert.equal(edited.isError, false, edited.text);
      assert.deepEqual(await fields(story).then((one) => [one?.title, one?.folders]), ["Checkout", ["tests"]]);

      const blank = await agent.call("plan_story", { title: "Blank", folders: [""], ...FOUNDED });
      assert.equal(blank.isError, true, blank.text);
      assert.deepEqual((await library.projectTree()).stories.map(({ title }) => title), ["Checkout"]);
    });
  });
});

test("9.45 plan_capability and edit_plan take a parent whose code, read from the project's code survey, has a folder with its own entry file, and refuse one whose code has none, naming the rule, with nothing written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
      const claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
      const pricing = idOf(await agent.call("plan_capability", { story, title: "Pricing", ...FOUNDED }));
      const receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
      const src = path.join(folder, "packages/shop/src");
      mkdirSync(path.join(src, "cart"), { recursive: true });
      writeFileSync(path.join(folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
      writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
      writeFileSync(path.join(src, "price.ts"), "export const price = () => 2;\n");
      writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
      writeFileSync(path.join(src, "pricing.test.ts"), 'import { price } from "./price.js";\ntest("2.1 a price holds", () => price());\n');
      const parentOf = async (id: string) => ((await library.get(id))?.fields as { parent?: string } | undefined)?.parent;
      const count = async () => (await library.projectTree()).stories[0]!.capabilities.length;

      const child = await agent.call("plan_capability", { story, title: "Cart lines", parent: claims, ...FOUNDED });
      assert.equal(child.isError, false, child.text);
      assert.equal(await parentOf(idOf(child)), claims, "planned under a parent whose code has src/cart with its own index.ts");
      const moved = await agent.call("edit_plan", { id: receipts, parent: claims });
      assert.equal(moved.isError, false, moved.text);
      assert.equal(await parentOf(receipts), claims, "corrected to sit under it");

      const planned = await count();
      const history = await library.history({ id: receipts });
      for (const refused of [
        await agent.call("plan_capability", { story, title: "Discounts", parent: pricing, ...FOUNDED }),
        await agent.call("edit_plan", { id: receipts, parent: pricing }),
      ]) {
        assert.equal(refused.isError, true, refused.text);
        assert.ok(refused.text.includes(pricing), `the refusal names the parent: ${refused.text}`);
        assert.match(refused.text, /entry file/, "and the rule: a folder with its own entry file");
        assert.match(refused.text, /nested package/, "or a nested package");
      }
      assert.equal(await count(), planned, "no capability was planned");
      assert.deepEqual(await library.history({ id: receipts }), history, "nor the correction written");
    });
  });
});

test("9.45 plan_capability and edit_plan run from a git worktree read that worktree's branch: a parent whose folder with its own entry file is committed on the branch, not on main, takes the nest there, though from main both are refused", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = (root: string) => path.join(root, "packages/shop");
    mkdirSync(path.join(shop(folder), "src"), { recursive: true });
    writeFileSync(path.join(shop(folder), "package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
    writeFileSync(path.join(shop(folder), "src/claim.ts"), "export const add = () => 1;\n");
    writeFileSync(path.join(shop(folder), "src/claims.test.ts"), 'import { add } from "./claim.js";\ntest("1.1 a claim holds", () => add());\n');
    git(folder, "init", "-b", "main");
    git(folder, "add", ".");
    git(folder, "-c", "commit.gpgsign=false", "commit", "-m", "Shop with flat claims");
    const lane = path.join(path.dirname(folder), "lane");
    git(folder, "worktree", "add", "-b", "claude/cart", lane);
    mkdirSync(path.join(shop(lane), "src/cart"), { recursive: true });
    writeFileSync(path.join(shop(lane), "src/cart/index.ts"), "export const add = () => 1;\n");
    writeFileSync(path.join(shop(lane), "src/claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
    git(lane, "add", ".");
    git(lane, "-c", "commit.gpgsign=false", "commit", "-m", "Claims gets src/cart with its own index.ts");
    const parentOf = async (id: string) => ((await library.get(id))?.fields as { parent?: string } | undefined)?.parent;

    let story = "";
    let claims = "";
    let receipts = "";
    await withAgent(folder, claudeCode("claude-main"), async (agent) => {
      story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
      claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
      receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
      for (const refused of [
        await agent.call("plan_capability", { story, title: "Cart lines", parent: claims, ...FOUNDED }),
        await agent.call("edit_plan", { id: receipts, parent: claims }),
      ]) {
        assert.equal(refused.isError, true, refused.text);
        assert.match(refused.text, /entry file/, `main's claims code is one flat file: ${refused.text}`);
      }
      assert.equal(await parentOf(receipts), undefined);
    });

    await withAgent(lane, claudeCode("claude-lane"), async (agent) => {
      const child = await agent.call("plan_capability", { story, title: "Cart lines", parent: claims, ...FOUNDED });
      assert.equal(child.isError, false, child.text);
      assert.equal(await parentOf(idOf(child)), claims, "planned under claims, whose src/cart/index.ts the worktree's branch adds");
      const moved = await agent.call("edit_plan", { id: receipts, parent: claims });
      assert.equal(moved.isError, false, moved.text);
      assert.equal(await parentOf(receipts), claims, "nested under claims from the worktree");
    });
  });
});

test("9.45 edit_plan's parent for a capability planned before the increment the session holds on a branch is applied at once to the live plan, not held as a pending change, and its reply says so", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/cart-lines");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
      const arc = idOf(await agent.call("plan_arc", { title: "Launch the shop", intent: "Sell", end_state: "Shoppers buy", stories: [story] }));
      const claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
      const receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
      const src = path.join(folder, "packages/shop/src");
      mkdirSync(path.join(src, "cart"), { recursive: true });
      writeFileSync(path.join(folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
      writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
      writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
      const increment = idOf(await agent.call("park_increment", { arc, title: "Cart lines", objective: "Nest receipts", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the cart lines" })).isError, false);
      const held = await agent.call("edit_plan", { id: receipts, description: "What the shopper keeps" });
      assert.match(held.text, new RegExp(`pending on increment ${increment}`), "an ordinary edit waits as a pending change");

      const moved = await agent.call("edit_plan", { id: receipts, parent: claims });
      assert.equal(moved.isError, false, moved.text);
      assert.doesNotMatch(moved.text, /pending on increment/, moved.text);
      assert.match(moved.text, /live plan/, `the reply says it went to the live plan: ${moved.text}`);
      assert.match(moved.text, /code/, `and why, its levels read from the code: ${moved.text}`);
      assert.equal(((await library.get(receipts))?.fields as { parent?: string }).parent, claims, "the live capability sits under its parent");
      const pending = ((await library.get(increment))?.fields as { pending?: { record: string; after?: Record<string, unknown> }[] }).pending ?? [];
      assert.deepEqual(pending.map(({ record, after }) => [record, after]), [[receipts, { description: "What the shopper keeps" }]], "no pending change carries the parent");
    });
  });
});

test("9.46 edit_plan clears a capability's parent with parent \"none\" in the live plan while the session holds an increment on a branch, and show_plan lists it unindented as a top capability", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/cart-lines");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
      const arc = idOf(await agent.call("plan_arc", { title: "Launch the shop", intent: "Sell", end_state: "Shoppers buy", stories: [story] }));
      const claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
      const receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
      const src = path.join(folder, "packages/shop/src");
      mkdirSync(path.join(src, "cart"), { recursive: true });
      writeFileSync(path.join(folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
      writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
      writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
      const increment = idOf(await agent.call("park_increment", { arc, title: "Cart lines", objective: "Unnest receipts", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the cart lines" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: receipts, parent: claims })).isError, false);
      const node = async () => (await library.projectTree()).stories[0]!.capabilities.find(({ id }) => id === receipts)!;
      assert.equal((await node()).parent, claims, "nested first");

      const cleared = await agent.call("edit_plan", { id: receipts, parent: "none" });
      assert.equal(cleared.isError, false, cleared.text);
      assert.equal("parent" in (await node()), false, "the live plan's capability has no parent");
      assert.equal("parent" in (((await library.get(receipts))?.fields ?? {}) as object), false, "its stored parent is gone");

      const shown = (await agent.call("show_plan")).text.split("\n").flatMap((line) => {
        const found = /^( *)Capability .*\((capability_[0-9a-f]{12})\):/.exec(line);
        return found === null ? [] : [[found[1]!.length, found[2]!] as const];
      });
      assert.deepEqual(shown, [[2, claims], [2, receipts]], "both listed as top capabilities of the story");
    });
  });
});

test("9.8 edit_plan sets and clears an arc's priority, refusing anything but a whole number of 1 or more or \"none\" with nothing written, and show_plan lists arcs by it, 1 first (ADR-0963)", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc: unranked } = await planned(agent);
      const ranked = idOf(await agent.call("plan_arc", { title: "Ranked arc", intent: "Go first", end_state: "Done first" }));
      const set = await agent.call("edit_plan", { id: ranked, priority: 2 });
      assert.equal(set.isError, false, set.text);
      assert.equal(((await library.get(ranked))?.fields as { priority?: number } | undefined)?.priority, 2);

      const history = await library.history({ id: ranked });
      for (const wrong of [0, 1.5, "first"]) assert.equal((await agent.call("edit_plan", { id: ranked, priority: wrong })).isError, true, `priority ${wrong} was taken`);
      assert.deepEqual(await library.history({ id: ranked }), history, "nothing was written");

      const plan = await agent.call("show_plan");
      const arcLines = plan.text.split("\n").filter((line) => line.startsWith("Arc "));
      assert.deepEqual(arcLines.map((line) => [ranked, unranked].find((id) => line.includes(id))), [ranked, unranked], plan.text);
      assert.match(arcLines[0]!, /priority 2/);

      assert.equal((await agent.call("edit_plan", { id: ranked, priority: "none" })).isError, false);
      assert.equal(((await library.get(ranked))?.fields as { priority?: number } | undefined)?.priority, undefined);
    });
  });
});

test("9.49 · edit_plan sets an arc's rules and an increment's rules, replacing those they had and keeping their other fields, and rules \"none\" leaves each with no rules field", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const increment = (await library.addIncrement({ arc, title: "Mailer", objective: "Send mail", body: "Red then green" })).id;
      const fieldsOf = async (id: string) => (await library.get(id))?.fields as Record<string, unknown>;
      const intent = (await fieldsOf(arc)).intent;

      for (const [id, first, second] of [
        [arc, "Cold rebuild: read nothing of 0.2's code.", "Cold rebuild, and no new dependencies."],
        [increment, "Mail goes through the outbox only.", "Mail goes through the outbox, retried twice."],
      ] as const) {
        const set = await agent.call("edit_plan", { id, rules: first });
        assert.equal(set.isError, false, set.text);
        assert.equal((await fieldsOf(id)).rules, first);
        const replaced = await agent.call("edit_plan", { id, rules: second });
        assert.equal(replaced.isError, false, replaced.text);
        assert.equal((await fieldsOf(id)).rules, second);
      }
      assert.deepEqual([(await fieldsOf(arc)).intent, (await fieldsOf(increment)).body], [intent, "Red then green"], "setting the rules keeps the other fields");

      for (const id of [arc, increment]) {
        const cleared = await agent.call("edit_plan", { id, rules: "none" });
        assert.equal(cleared.isError, false, cleared.text);
        const fields = await fieldsOf(id);
        assert.equal("rules" in fields, false, JSON.stringify(fields));
      }
    });
  });
});

test("9.50 · edit_plan sets the default rules an increment leaves out (leaves_out), in the order given, replacing the list it had and keeping its other fields, and an empty leaves_out leaves it with no leavesOut field", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const principle = async (title: string) => (await library.writeKnowledge("principle", { title, description: `${title}, in one line.`, statement: "S.", why: "W.", howToApply: "H." })).id;
      const slowGrowth = await principle("Slow growth");
      const minimumToRed = await principle("Minimum test to red");
      const plainLanguage = await principle("Plain language first");
      await library.writeKnowledge("agent", { title: "builder", description: "The builder.", oneLine: "The builder.", role: "R.", outcome: "O.", context: [plainLanguage], tools: "T.", workflow: "W.", rules: [slowGrowth, minimumToRed, plainLanguage] });
      const increment = (await library.addIncrement({ arc, title: "Mailer", objective: "Send mail", body: "Red then green" })).id;
      const fieldsOf = async () => (await library.get(increment))?.fields as Record<string, unknown>;

      const set = await agent.call("edit_plan", { id: increment, leaves_out: [minimumToRed, slowGrowth] });
      assert.equal(set.isError, false, set.text);
      assert.deepEqual((await fieldsOf()).leavesOut, [minimumToRed, slowGrowth]);
      const replaced = await agent.call("edit_plan", { id: increment, leaves_out: [plainLanguage] });
      assert.equal(replaced.isError, false, replaced.text);
      assert.deepEqual([(await fieldsOf()).leavesOut, (await fieldsOf()).body], [[plainLanguage], "Red then green"], "the list is replaced and the body kept");

      const cleared = await agent.call("edit_plan", { id: increment, leaves_out: [] });
      assert.equal(cleared.isError, false, cleared.text);
      const fields = await fieldsOf();
      assert.equal("leavesOut" in fields, false, JSON.stringify(fields));
    });
  });
});

test("10.10 edit_plan refuses an increment's capabilities list a capability already on the list of another live session's claimed increment, naming that increment and its holder, with nothing written; the same session's own lists, and a list whose increment is released, are not refused (ADR-0949 D2)", async () => {
  await withProject(async ({ folder, library }) => {
    const capabilitiesOf = async (id: string) => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities;
    let theirs = "";
    let capability = "";
    let arc = "";
    let mine = "";
    let own = "";
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      ({ arc, capability } = await planned(agent));
      theirs = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: theirs, reason: "driving the email form" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: theirs, capabilities: [capability] })).isError, false);
      own = idOf(await agent.call("park_increment", { arc, title: "Form polish", objective: "Polish it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: own, reason: "polishing the form" })).isError, false);
      const shared = await agent.call("edit_plan", { id: own, capabilities: [capability] });
      assert.equal(shared.isError, false, `a session's own two lists may share: ${shared.text}`);
    });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      mine = idOf(await agent.call("park_increment", { arc, title: "Form copy", objective: "Reword it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: mine, reason: "rewording the form" })).isError, false);
      const history = await library.history({ id: mine });
      const refused = await agent.call("edit_plan", { id: mine, capabilities: [capability] });
      assert.equal(refused.isError, true, refused.text);
      assert.ok(refused.text.includes(theirs) && refused.text.includes("claude-1") && refused.text.includes(capability), refused.text);
      assert.deepEqual(await library.history({ id: mine }), history, "nothing was written");
    });
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      for (const increment of [theirs, own]) assert.equal((await agent.call("release", { increment })).isError, false);
    });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      const allowed = await agent.call("edit_plan", { id: mine, capabilities: [capability] });
      assert.equal(allowed.isError, false, allowed.text);
      assert.deepEqual(await capabilitiesOf(mine), [capability]);
    });
  });
});

test("10.10 edit_plan with project <another> refuses an increment's capabilities list a capability already on the list of an increment another live session holds in that project's library, naming it and its holder, with nothing written, called from a folder whose project is not that one (ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const productName = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      const arc = (await product.createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" })).id;
      const story = await product.addStory({ title: "Sign up" });
      const form = await product.addCapability({ story: story.id, title: "Form" });
      const theirs = await product.addIncrement({ arc, title: "Email form", objective: "Build it", body: "Red then green", capabilities: [form.id] } as never);
      const mine = await product.addIncrement({ arc, title: "Form copy", objective: "Reword it", body: "Red then green" });
      assert.equal((await claim({ log, library: product, project: productName, session: "claude-1", harness: "claude-code" }, theirs.id, "driving the email form")).ok, true);
      await withAgent(folder, codex("codex-1"), async (agent) => {
        const history = await product.history({ id: mine.id });
        const refused = await agent.call("edit_plan", { id: mine.id, capabilities: [form.id], project: productName });
        assert.equal(refused.isError, true, refused.text);
        assert.match(refused.text, new RegExp(`${form.id} is already on the capabilities list of ${theirs.id}, which .*session claude-1 holds \\(driving the email form\\)`));
        assert.deepEqual(await product.history({ id: mine.id }), history, "nothing was written");
      });
    } finally {
      await storytree.close();
      await dropTestProjects([productName]);
    }
  });
});

test("10.19 edit_plan takes a capability off an increment's list though one it keeps is on the list of another live session's claimed increment: only the capabilities an edit adds are checked (ADR-0949 D2)", async () => {
  await withProject(async ({ folder, library }) => {
    let arc = "";
    let capability = "";
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      ({ arc, capability } = await planned(agent));
      const theirs = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: theirs, reason: "driving the email form" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: theirs, capabilities: [capability] })).isError, false);
    });
    const story = ((await library.get(capability))?.fields as { story: string }).story;
    const copy = await library.addCapability({ story, title: "Copy" });
    const mine = await library.addIncrement({ arc, title: "Form copy", objective: "Reword it", body: "…" });
    await library.editIncrement(mine.id, { capabilities: [capability, copy.id] });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      const dropped = await agent.call("edit_plan", { id: mine.id, capabilities: [capability] });
      assert.equal(dropped.isError, false, `dropping a capability adds none to check: ${dropped.text}`);
      assert.deepEqual(((await library.get(mine.id))?.fields as { capabilities?: string[] }).capabilities, [capability]);
    });
  });
});

test("10.14 edit_plan lets the session holding a capability's claim list it, though a lane that backed off from that claim left it on its own claimed increment's list", async () => {
  await withProject(async ({ folder, library }) => {
    let arc = "";
    let capability = "";
    let mine = "";
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      ({ arc, capability } = await planned(agent));
      mine = idOf(await agent.call("park_increment", { arc, title: "Short phone claims step", objective: "Fit it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: mine, reason: "fitting the claims step" })).isError, false);
      assert.equal((await agent.call("claim", { capability, reason: "editing the pages" })).isError, false);
    });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      const theirs = idOf(await agent.call("park_increment", { arc, title: "Checkout copy", objective: "Reword it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: theirs, reason: "rewording checkout" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: theirs, capabilities: [capability] })).isError, false);
      assert.equal((await agent.call("claim", { capability, reason: "rewording checkout" })).isError, true, "the lane backs off, its list left as it was");
    });
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const listed = await agent.call("edit_plan", { id: mine, capabilities: [capability] });
      assert.equal(listed.isError, false, listed.text);
      assert.deepEqual(((await library.get(mine))?.fields as { capabilities?: string[] }).capabilities, [capability]);
    });
  });
});

test("6.39 a tool call's reads do not grow with the log's length: the same calls (show the plan, claim, read the context, release) take about as much from the store in a project whose log holds weeks of history as in one whose log holds an hour's", { timeout: 120_000 }, async (t) => {
  const taken: number[] = [];
  let history = 0;
  for (const long of [false, true]) {
    const which = long ? "weeks of log" : "an hour of log";
    await withProject(async ({ folder, project, library, log }) => {
      let emailForm = "";
      await t.test(`${which}: the project and its log are written`, async () => {
        const story = await library.addStory({ title: "Visitor can sign up" });
        emailForm = (await library.addCapability({ title: "Email form", story: story.id })).id;
        for (const session of ["cc-1", "cc-2"]) {
          await log.append(project, { session, harness: "claude-code", source: "hook", folder, kind: "session-started", how: "startup", transcript: path.join(folder, `${session}.jsonl`) });
          await log.append(project, { session, harness: "claude-code", source: "hook", folder, kind: "command-run", command: "pnpm test", call: `${session}-call` });
        }
        if (long) history = await longHistory(project, folder, 400, hostname().trim());
      });
      const store = await countingStore();
      try {
        await t.test(`${which}: the calls answer through a counting store`, async () => {
          const dataDir = path.join(folder, "..", "counted", "pgdata");
          mkdirSync(path.dirname(dataDir), { recursive: true });
          placeTestServer(dataDir, { port: store.port });
          await approveCheckout(folder, project, path.dirname(dataDir));
          await withAgent(folder, claudeCode("cc-1", { dataDir }), async (agent) => {
            for (const [tool, args] of [["show_plan", {}], ["claim", { capability: emailForm, reason: "building it" }], ["read_context", {}], ["release", { capability: emailForm }]] as const) {
              const answer = await agent.call(tool, args);
              assert.equal(answer.isError, false, `${tool}: ${answer.text}`);
            }
          });
        });
        await t.test(`${which}: the store goes quiet`, async () => {
          await store.settled(500, 30_000);
          taken.push(store.received());
        });
      } finally {
        await store.close();
      }
    });
  }
  assert.ok(history > 20_000_000, `the long history is weeks' worth: ${history} bytes`);
  assert.ok(taken[1]! - taken[0]! < 128 * 1024, `the calls took ${taken[0]} bytes from a short log and ${taken[1]} from one ${history} bytes longer: no more than 128 KiB apart`);
});

test("9.9 edit_plan and retire_from_plan, under an increment's claim, hold a change to a record planned before it (an edge's retirement too) as a pending change on the increment, leaving the live record alone (ADR-0966 D1; the rule itself is 10.29's)", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/address-form");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const contract = idOf(await agent.call("plan_contract", { capability, title: "Accepts a valid address" }));
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: capability }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Address form", objective: "Rename it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the address form" })).isError, false);
      const live = await library.get(capability);

      const edited = await agent.call("edit_plan", { id: capability, title: "Address form", description: "Where they type it" });
      assert.equal(edited.isError, false, edited.text);
      assert.match(edited.text, new RegExp(`pending on increment ${increment}`));
      const retired = await agent.call("retire_from_plan", { id: contract, reason: "overtaken by the address form" });
      assert.equal(retired.isError, false, retired.text);
      assert.match(retired.text, new RegExp(`pending on increment ${increment}`));
      assert.deepEqual(await library.get(capability), live, "the live capability is left alone");
      assert.notEqual(await library.get(contract), null, "the contract is still live");
      const unlinked = await agent.call("retire_from_plan", { id: edge, reason: "the link reads the form some other way" });
      assert.equal(unlinked.isError, false, unlinked.text);
      assert.match(unlinked.text, new RegExp(`pending on increment ${increment}`), "an edge's retirement waits as a capability's does");
      assert.notEqual(await library.get(edge), null, "the edge is still live");
      const pending = ((await library.get(increment))?.fields as { pending?: { record: string; after?: unknown; retire?: string }[] }).pending;
      assert.deepEqual(pending?.map(({ record, after, retire }) => [record, after, retire]), [
        [capability, { title: "Address form", description: "Where they type it" }, undefined],
        [contract, undefined, "overtaken by the address form"],
        [edge, undefined, "the link reads the form some other way"],
      ]);
    });
  });
});

test("library 4.62 · plan_edge, under an increment's claim holding a pending retire of an edge, plans that edge's reverse, leaving the retired edge live; the reverse of an edge with no retire pending is refused as a loop", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/reverse-link");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const welcome = idOf(await agent.call("plan_capability", { story, title: "Welcome email", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: capability }));
      assert.equal((await agent.call("plan_edge", { from: welcome, to: capability })).isError, false);
      const increment = idOf(await agent.call("park_increment", { arc, title: "Form reads the link", objective: "Reverse the link", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "reversing the link" })).isError, false);
      const unlinked = await agent.call("retire_from_plan", { id: edge, reason: "the form depends on the link instead" });
      assert.match(unlinked.text, new RegExp(`pending on increment ${increment}`));

      const reversed = await agent.call("plan_edge", { from: capability, to: link });
      assert.equal(reversed.isError, false, reversed.text);
      assert.match(reversed.text, new RegExp(`^Planned edge edge_[0-9a-f]+: ${capability} depends on ${link}\\.`));
      assert.deepEqual((await library.get(idOf(reversed)))?.fields, { from: capability, to: link });
      assert.deepEqual((await library.get(edge))?.fields, { from: link, to: capability }, "the retired edge is still live until the branch merges");

      const looped = await agent.call("plan_edge", { from: capability, to: welcome });
      assert.equal(looped.isError, true, looped.text);
      assert.match(looped.text, new RegExp(`dependency loop between capabilities: ${capability} → ${welcome} → ${capability}`));
      const edges = (await library.projectTree()).stories.flatMap((node) => node.edges ?? []);
      assert.deepEqual(edges.filter(({ from }) => from === capability).map(({ to }) => to), [link], "the refused edge is not written");
    });
  });
});

test("9.9 edit_plan with project <another>, under an increment's claim in that project's library on a branch, holds a change to a record planned before it as a pending change on that increment, leaving the live record alone, called from a folder whose project is not that one (ADR-0966 D1, ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const productName = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      const arc = (await product.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" })).id;
      const story = await product.addStory({ title: "Sign up" });
      const form = await product.addCapability({ story: story.id, title: "Form" });
      const increment = (await product.addIncrement({ arc, title: "Address form", objective: "Rename it", body: "Red then green" })).id;
      assert.equal((await claim({ log, library: product, project: productName, session: "claude-1", harness: "claude-code", branch: "claude/address-form" }, increment, "driving the address form")).ok, true);
      const live = await product.get(form.id);
      await withAgent(folder, claudeCode("claude-1"), async (agent) => {
        const edited = await agent.call("edit_plan", { id: form.id, description: "Where they type it", project: productName });
        assert.equal(edited.isError, false, edited.text);
        assert.match(edited.text, new RegExp(`pending on increment ${increment}`), edited.text);
      });
      assert.deepEqual(await product.get(form.id), live, "the live capability is left alone");
      const pending = ((await product.get(increment))?.fields as { pending?: { record: string; after?: unknown }[] }).pending;
      assert.deepEqual(pending?.map(({ record, after }) => [record, after]), [[form.id, { description: "Where they type it" }]]);
    } finally {
      await storytree.close();
      await dropTestProjects([productName]);
    }
  });
});

test("9.22 edit_plan with live: true, under an increment's claim, corrects a story, capability or contract in the live plan, writing no pending change on the increment, and the session still holds its increment, so the pool never takes it in a release gap (ADR-0966 D1's note)", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const mail = idOf(await agent.call("plan_capability", { story, title: "Mail", ...FOUNDED }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Address form", objective: "Rename it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the address form" })).isError, false);

      const edited = await agent.call("edit_plan", { id: capability, depends_on: [mail], live: true });
      assert.equal(edited.isError, false, edited.text);
      assert.doesNotMatch(edited.text, /pending/);
      assert.deepEqual(await library.dependsOn(capability), [mail], "the live capability is corrected");
      assert.deepEqual(((await library.get(increment))?.fields as { pending?: unknown[] }).pending ?? [], [], "nothing waits on the increment");
      await withAgent(folder, claudeCode("claude-2"), async (other) => {
        assert.equal((await other.call("claim", { increment, reason: "taking it in a gap" })).isError, true, "the increment is still held");
      });
    });
  });
});

test("9.25 park_increment naming a capability another open increment lists is refused, naming that increment and its arc, with nothing written; edit_plan newly listing it on an increment is not refused, and says that increment, its title and its arc in a notice that the edit is saved", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, capability } = await planned(agent);
      const first = idOf(await agent.call("park_increment", { arc, title: "Route the form", objective: "Route it", body: "Red then green", capabilities: [capability] }));
      const before = await library.history();
      const refused = await agent.call("park_increment", { arc, title: "Route the form again", objective: "Route it", body: "Red then green", capabilities: [capability] });
      assert.equal(refused.isError, true, refused.text);
      assert.ok(refused.text.includes(first) && refused.text.includes(arc) && refused.text.includes(capability), refused.text);
      assert.deepEqual(await library.history(), before, "nothing was written");

      const second = idOf(await agent.call("park_increment", { arc, title: "Route the checks", objective: "Route them", body: "Red then green" }));
      const told = await agent.call("edit_plan", { id: second, capabilities: [capability] });
      assert.equal(told.isError, false, told.text);
      assert.deepEqual(((await library.get(second))?.fields as { capabilities?: string[] }).capabilities, [capability], "the edit is written");
      const [, line, ...more] = told.text.split("\n");
      assert.ok(more.length === 0 && line !== undefined && line.includes(first) && line.includes("Route the form") && line.includes(arc) && line.includes(capability), told.text);
      assert.ok(line.includes("your edit is saved") && !refused.text.includes(line.replace(/\.$/, "")), `the notice says the edit saved, worded apart from the park's refusal: ${told.text}`);

      const again = await agent.call("edit_plan", { id: second, capabilities: [capability], title: "Route the checks and form" });
      assert.equal(again.text.split("\n").length, 1, `a capability it already listed is not told of again: ${again.text}`);
    });
  });
});

test("9.17 plan_capability, under an increment's claim, judges the story's capability numbers as that increment's pending changes would leave it: a number a pending move out of the story frees is given, and one a pending move into the story brings is refused", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/address-form");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const reset = idOf(await agent.call("plan_story", { title: "Visitor can reset a password", ...FOUNDED }));
      const link = idOf(await agent.call("plan_capability", { story: reset, title: "Reset link", ...FOUNDED }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Swap the forms", objective: "Move them", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "swapping the forms" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: capability, story: reset, title: "2 · Email form" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: link, story, title: "2 · Reset link" })).isError, false);

      const freed = await agent.call("plan_capability", { story, title: "1 · Magic link", ...FOUNDED });
      assert.equal(freed.isError, false, freed.text);
      assert.equal((await library.get(idOf(freed)))?.fields["title" as never], "1 · Magic link", "the number the pending move frees is given");
      const taken = await agent.call("plan_capability", { story, title: "2 · Passkey", ...FOUNDED });
      assert.equal(taken.isError, true, "the number a pending move brings into the story is taken");
      assert.match(taken.text, new RegExp(`capability number 2 is taken: ${link}`));
      assert.equal((await library.get(capability))?.fields["story" as never], story, "the live plan is unchanged");
    });
  });
});

test("12.1 import_project imports a folder into the project as imported stories, one per package, naming each with the count of capabilities drawn from its code and asking the agent to name and describe them, never to merge, split or redraw them; a folder inside the project gets a readable refusal and nothing is written", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "packages", "cart"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    writeFileSync(path.join(shop, "packages", "cart", "package.json"), JSON.stringify({ name: "@shop/cart" }));
    writeFileSync(path.join(shop, "packages", "cart", "index.js"), "export const cart = 1;\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const imported = await agent.call("import_project", { folder: "../shop" });
      assert.equal(imported.isError, false, imported.text);
      const stories = (await library.list("story")).filter((story) => story.fields.mapped !== undefined);
      assert.deepEqual(stories.map((story) => story.fields.title), ["@shop/cart"]);
      assert.ok(imported.text.includes(stories[0]!.id), imported.text);
      assert.match(imported.text, /: 1 imported stories added: /, "the reply calls the import's stories imported");
      assert.ok(imported.text.includes(`"@shop/cart" (${stories[0]!.id}), capabilities drawn: 1`), imported.text);
      assert.match(imported.text, /Name and describe each capability storytree drew with edit_plan/, imported.text);
      assert.match(imported.text, /Do not merge, split or redraw them/, imported.text);
      assert.doesNotMatch(imported.text, /map (its|their) capabilities by reading it/, "every story added is one storytree reads");

      mkdirSync(path.join(folder, "vendor"));
      writeFileSync(path.join(folder, "vendor", "package.json"), JSON.stringify({ name: "vendor" }));
      const inside = await agent.call("import_project", { folder: "vendor" });
      assert.equal(inside.isError, true);
      assert.match(inside.text, /inside storytree project/);
      assert.equal((await library.list("story")).length, stories.length, "nothing was written");
    });
  });
});

test("9.23 · plan_story in a project whose folder declares a JavaScript, TypeScript or Python package no story stands for is refused, naming each and import_project; once imported it plans a story for a new package (regression: four task-shaped stories on checkbox, 2026-11-04)", async () => {
  await withProject(async ({ folder, library }) => {
    writeFileSync(path.join(folder, "pyproject.toml"), "[project]\nname = \"checkbox\"\nversion = \"0.1.0\"\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const refused = await agent.call("plan_story", { title: "Task 1: ingest contracts", ...FOUNDED });
      assert.equal(refused.isError, true, refused.text);
      assert.match(refused.text, /"checkbox"/);
      assert.match(refused.text, /import_project/);
      assert.equal((await library.list("story")).length, 0, "nothing was written");

      assert.equal((await agent.call("import_project", { folder: "." })).isError, false);
      const planned = await agent.call("plan_story", { title: "Review dashboard", ...FOUNDED });
      assert.equal(planned.isError, false, planned.text);
    });
  });
  await withProject(async ({ folder, library }) => {
    writeFileSync(path.join(folder, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    for (const name of ["cart", "till"]) {
      mkdirSync(path.join(folder, "packages", name), { recursive: true });
      writeFileSync(path.join(folder, "packages", name, "package.json"), JSON.stringify({ name }));
    }
    await library.mapStories(folder, [{ package: "packages/cart", title: "cart", folders: ["packages/cart"] }]);
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const planned = await agent.call("plan_story", { title: "Loyalty card", ...FOUNDED });
      assert.equal(planned.isError, false, planned.text);
    });
  });
});

test("12.4 import_project on a folder already imported says the commit recorded before and now, counts the files changed between them naming up to ten of each, and names each capability the redraw from its code added and retired", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "src"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    writeFileSync(path.join(shop, "src", "menu.ts"), "export const menu = 1;\n");
    git(shop, "init", "-q");
    git(shop, "add", ".");
    git(shop, "commit", "-qm", "one");
    git(shop, "remote", "add", "origin", "https://github.com/shop/shop.git");
    const one = git(shop, "rev-parse", "HEAD").trim();
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const first = await agent.call("import_project", { folder: "../shop" });
      assert.doesNotMatch(first.text, /commit/, "a first import has no commit before it to compare");
      const [story] = (await library.list("story")).filter((found) => found.fields.mapped !== undefined);
      const menu = (await library.list("capability")).find((capability) => capability.fields.story === story!.id && capability.fields.covers?.includes("src/menu.ts"))!;
      assert.match((await agent.call("import_project", { folder: "../shop" })).text, new RegExp(`The commit did not move: ${one.slice(0, 12)}`));

      for (let file = 1; file <= 12; file += 1) writeFileSync(path.join(shop, "src", `f${String(file).padStart(2, "0")}.ts`), "export {};\n");
      git(shop, "rm", "-q", "src/menu.ts");
      git(shop, "add", "-A");
      git(shop, "commit", "-qm", "two");
      const two = git(shop, "rev-parse", "HEAD").trim();
      const again = await agent.call("import_project", { folder: "../shop" });
      assert.equal(again.isError, false, again.text);
      assert.match(again.text, new RegExp(`The commit moved from ${one.slice(0, 12)} to ${two.slice(0, 12)}`));
      assert.match(again.text, /12 added, 0 changed, 1 removed/);
      assert.match(again.text, /added: src\/f01\.ts, .*src\/f10\.ts, and 2 more/);
      assert.doesNotMatch(again.text.split("\n").find((line) => line.startsWith("  added: "))!, /src\/f11\.ts/, "the files line names ten");
      assert.match(again.text, /removed: src\/menu\.ts/);
      assert.match(again.text, new RegExp(`Story "shop" \\(${story!.id}\\) is redrawn from its code`));
      assert.match(again.text, new RegExp(`retired "1 · src/menu\\.ts" \\(${menu.id}\\)`));
      const f01 = (await library.list("capability")).find((capability) => capability.fields.story === story!.id && capability.fields.covers?.includes("src/f01.ts"))!;
      assert.match(again.text, new RegExp(`added "\\d+ · src/f01\\.ts" \\(${f01.id}\\)`));
    });
  });
});

test("map 3.8 focus answers for an imported story from the folder this machine imports it from", async () => {
  await withProject(async ({ folder }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "src"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    writeFileSync(path.join(shop, "src", "index.ts"), "export const shop = 1;\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      assert.equal((await agent.call("import_project", { folder: "../shop" })).isError, false);
      const focused = await agent.call("focus", { select: "file:src/index.ts", up: 1, mode: "show" });
      assert.equal(focused.isError, false, focused.text);
      assert.match(focused.text, /Imported: 2/);
      assert.match(focused.text, /story\s+story_\w+\s+shop\s+\[imported\]/);
    });
  });
});

test("map 3.9 focus with crossing counts the imports across a line in an imported island, and lists them on show", async () => {
  await withProject(async ({ folder }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "src", "ui"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    writeFileSync(path.join(shop, "src", "ui", "menu.ts"), "export const menu = 1;\n");
    writeFileSync(path.join(shop, "src", "index.ts"), "import { menu } from \"./ui/menu.js\";\nexport const shop = menu;\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      assert.equal((await agent.call("import_project", { folder: "../shop" })).isError, false);
      const counted = await agent.call("focus", { crossing: ["src/ui"] });
      assert.equal(counted.isError, false, counted.text);
      assert.match(counted.text, /In, from the island's other files: 1 file, 1 import/);
      const shown = await agent.call("focus", { crossing: ["src/ui"], select: "story:shop", mode: "show" });
      assert.match(shown.text, /in\s+island\s+src\/index\.ts -> src\/ui\/menu\.ts/);
      const neither = await agent.call("focus", {});
      assert.equal(neither.isError, true);
    });
  });
});

test("10.15 edit_plan records the escape an increment fixes, the change that caused it (a pull request with its merge commit) and the story it hit, its \"none\" clears it, and a story that is not live or a pull request without its commit is refused with nothing written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story } = await planned(agent);
      const fix = idOf(await agent.call("park_increment", { arc, title: "Fix sign-up", objective: "Mend it", body: "Red then green" }));
      const escapeOf = async () => ((await library.get(fix))?.fields as { escape?: unknown }).escape;

      assert.equal(idOf(await agent.call("edit_plan", { id: fix, escape: { caused_by: "#1234", commit: "9807a1e", story } })), fix);
      assert.deepEqual(await escapeOf(), { causedBy: "#1234", commit: "9807a1e", story });

      for (const escape of [{ caused_by: "#99", commit: "9807a1e", story: arc }, { caused_by: "#99", story }]) {
        const refused = await agent.call("edit_plan", { id: fix, escape });
        assert.equal(refused.isError, true);
      }
      assert.deepEqual(await escapeOf(), { causedBy: "#1234", commit: "9807a1e", story }, "nothing written");

      assert.equal(idOf(await agent.call("edit_plan", { id: fix, escape: "none" })), fix);
      assert.equal(await escapeOf(), undefined);
    });
  });
});

test("10.13 park_increment and edit_plan set an increment's machine to a machine Machines knows, edit_plan's \"none\" clears it, and an unknown name is refused with nothing written; \"cloud\" names a cloud container, and clear_wait on its owner wait says the pool never starts it", async () => {
  await withProject(async ({ folder, library }) => {
    const mint = `m-${randomBytes(4).toString("hex")}`;
    const storytree = await connect({ url: testServerUrl() });
    try {
      await withTempDir((home) => nameThisMachine(storytree, mint, { home, host: `host-${randomBytes(4).toString("hex")}` }));
    } finally {
      await storytree.close();
    }
    const unknown = `m-${randomBytes(4).toString("hex")}`;
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const machineOf = async (id: string) => ((await library.get(id))?.fields as { machine?: string }).machine;
      const installer = idOf(await agent.call("park_increment", { arc, title: "Installer", objective: "Install", body: "Red then green", machine: mint }));
      assert.equal(await machineOf(installer), mint);

      const before = (await library.arcView(arc))?.increments.length;
      const refusedPark = await agent.call("park_increment", { arc, title: "Elsewhere", objective: "Install", body: "Red then green", machine: unknown });
      assert.equal(refusedPark.isError, true);
      assert.match(refusedPark.text, new RegExp(`no machine is called "${unknown}"`));
      assert.equal((await library.arcView(arc))?.increments.length, before, "nothing parked");

      const refusedEdit = await agent.call("edit_plan", { id: installer, machine: unknown });
      assert.equal(refusedEdit.isError, true);
      assert.equal(await machineOf(installer), mint, "nothing written");

      assert.equal(idOf(await agent.call("edit_plan", { id: installer, machine: "none" })), installer);
      assert.equal(await machineOf(installer), undefined);
      assert.equal(idOf(await agent.call("edit_plan", { id: installer, machine: mint })), installer);
      assert.equal(await machineOf(installer), mint);

      const proof = idOf(await agent.call("park_increment", { arc, title: "Cloud proof", objective: "Prove it in a cloud container", body: "Red then green", machine: "cloud" }));
      assert.equal(await machineOf(proof), "cloud");
      assert.equal((await agent.call("set_wait", { waiter: proof, for: "owner", note: "start a cloud session", why: "it unblocks the work" })).isError, false);
      const unwaited = await agent.call("clear_wait", { waiter: proof, for: "owner", reason: "he gave the cloud container its key" });
      assert.equal(unwaited.isError, false, unwaited.text);
      assert.match(unwaited.text, /cloud container[\s\S]*the pool never starts it/);
      assert.doesNotMatch(unwaited.text, /pool may start it/);
    });
  });
});

test("9.15 edit_plan on project-anchor writes the project's what and audience, a half at a time, and refuses any other field with nothing written; a story takes no audience (ADR-1085 D1, ADR-1096)", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED }));
      const written = await library.history({ id: story });
      assert.equal((await agent.call("edit_plan", { id: story, audience: "first-time visitors" })).isError, true, "a story has no audience");
      assert.deepEqual(await library.history({ id: story }), written, "nothing was written");

      const what = await agent.call("edit_plan", { id: "project-anchor", what: "a shop builder" });
      assert.equal(what.isError, false, what.text);
      assert.deepEqual(await library.anchor(), { what: "a shop builder" });
      assert.equal((await agent.call("edit_plan", { id: "project-anchor", audience: "small shops" })).isError, false);
      assert.deepEqual(await library.anchor(), { what: "a shop builder", audience: "small shops" });

      const history = await library.history({ id: "project-anchor" });
      for (const wrong of [{ title: "Shop" }, { what: "" }, {}]) assert.equal((await agent.call("edit_plan", { id: "project-anchor", ...wrong })).isError, true, JSON.stringify(wrong));
      assert.equal((await agent.call("edit_plan", { id: story, what: "a shop" })).isError, true, "a story has no what");
      assert.deepEqual(await library.history({ id: "project-anchor" }), history, "nothing was written");
    });
  });
});

test("9.16 show_plan says the project's anchor first (or that it has none), and a plan-health line naming only the anchor's missing half, which fails nothing; it names no story for an audience (ADR-1085 D1, ADR-1096)", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story } = await planned(agent);
      let plan = await agent.call("show_plan");
      assert.equal(plan.isError, false, plan.text);
      let lines = plan.text.split("\n");
      assert.match(lines[0]!, /no anchor yet/, plan.text);
      assert.ok(!plan.text.includes("audience"), plan.text);
      assert.match(lines.find((line) => line.includes(story))!, /\(story_[0-9a-f]+\): [^;]+$/, "a story's line ends at its health");

      await agent.call("edit_plan", { id: "project-anchor", what: "a shop builder" });
      plan = await agent.call("show_plan");
      lines = plan.text.split("\n");
      assert.equal(lines[0], "Anchor (project-anchor): a shop builder, for (who it is for, not yet said)");
      assert.equal(lines[1], "Plan health (it fails nothing): the anchor does not yet say who it is for.");

      await agent.call("edit_plan", { id: "project-anchor", audience: "small shops and their customers" });
      plan = await agent.call("show_plan");
      lines = plan.text.split("\n");
      assert.equal(lines[0], "Anchor (project-anchor): a shop builder, for small shops and their customers");
      assert.ok(!plan.text.includes("Plan health"), "nothing unsaid, nothing said about it");
    });
  });
});

test("9.18 apply_pending applies an open increment's pending plan changes under a merged pull request's mark, and refuses one that has not merged, applying nothing", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("lane"), async (agent) => {
      const { arc, capability } = await planned(agent);
      const increment = await library.addIncrement({ arc, title: "Sign-up form", objective: "Describe it", body: "Red then green" });
      await library.advanceIncrement(increment.id, "active");
      await library.pendChange(increment.id, { record: capability, fields: { description: "Where they type it" } });
      writeFileSync(path.join(folder, "pr"), "const number = Number(process.argv[3]);\nprocess.stdout.write(JSON.stringify({ number, isCrossRepository: false, ...(number === 151 ? { state: 'MERGED', mergedAt: '2026-10-31T12:00:00Z' } : { state: 'OPEN', mergedAt: null }) }));\n");
      await withTempDir(async (ghFolder) => {
        const gh = path.join(ghFolder, process.platform === "win32" ? "gh.exe" : "gh");
        if (process.platform === "win32") copyFileSync(process.execPath, gh);
        else symlinkSync(process.execPath, gh);
        const PATH = process.env.PATH;
        process.env.PATH = [ghFolder, PATH ?? ""].join(path.delimiter);
        try {
          const refused = await agent.call("apply_pending", { increment: increment.id, pr: "#152" });
          assert.equal(refused.isError, true);
          assert.match(refused.text, /#152 has not merged/);
          assert.equal(((await library.get(increment.id))?.fields as { pending?: unknown[] }).pending?.length, 1, "nothing applied");

          const applied = await agent.call("apply_pending", { increment: increment.id, pr: "#151" });
          assert.equal(applied.isError, false, applied.text);
          assert.match(applied.text, new RegExp(`Applied 1 of increment ${increment.id}'s pending plan changes at the merge of PR #151: ${capability}`));
          assert.equal(((await library.get(capability))?.fields as { description?: string }).description, "Where they type it");
        } finally {
          process.env.PATH = PATH;
        }
      });
    });
  });
});

test("9.31 · plan_contract given an open increment adds the new contract to that increment's links, so selecting its arc rings the contract's gate; an id that is not an open increment is refused before any write", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability: form } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: form }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Link reads the form", objective: "Fix it", body: "Red then green", links: [story] }));

      const planned31 = await agent.call("plan_contract", { edge, increment, title: "The link reads the form's checked address" });
      assert.notEqual(planned31.isError, true, planned31.text);
      const contract = idOf(planned31);
      const { status, links } = (await library.get(increment))!.fields as { status: string; links?: string[] };
      assert.deepEqual(links, [story, contract], "the contract joins the increment's links, beside what it already cited");
      assert.notEqual(status, "closed");
      assert.match(planned31.text, new RegExp(`${increment}.*ring`), planned31.text);

      const before = (await library.projectTree()).stories[0]!.edges?.[0]?.contracts.length;
      for (const wrong of [story, "increment_000000000000"]) {
        const refused = await agent.call("plan_contract", { capability: form, increment: wrong, title: "Belongs to no increment" });
        assert.equal(refused.isError, true, wrong);
        assert.match(refused.text, /not an open increment|No library this folder reads holds increment/, refused.text);
      }
      await agent.call("close_increment", { increment, disposition: "withdrawn", note: "replaced" });
      const closed = await agent.call("plan_contract", { edge, increment, title: "Too late" });
      assert.equal(closed.isError, true, "a closed increment rings no gate");
      const tree = await library.projectTree();
      assert.equal(tree.stories[0]!.edges?.[0]?.contracts.length, before, "nothing was written on a refusal");
      assert.deepEqual(tree.stories[0]!.capabilities.find(({ id }) => id === form)?.contracts, [], "nothing was written on a refusal");
    });
  });
});

test("9.32 · edit_plan moving a contract to another capability says when its number changed, from what to what, and that its tests' titles take the new number; held, it says the number changes on apply", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/context-service");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const arc = idOf(await agent.call("plan_arc", { title: "Launch v1", intent: "Ship it", end_state: "It serves", stories: [story] }));
      const retrieval = idOf(await agent.call("plan_capability", { story, title: "Retrieval", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "Context API", ...FOUNDED }));
      const src = path.join(folder, "packages/context-service/src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(folder, "packages/context-service/package.json"), JSON.stringify({ name: "context-service" }));
      writeFileSync(path.join(src, "retrieval.test.js"), 'import { test } from "node:test";\ntest("1.1 finds a matter\'s documents", () => {});\n');
      const ranked = idOf(await agent.call("plan_contract", { capability: api, title: "Ranks by recency" }));
      const cited = idOf(await agent.call("plan_contract", { capability: api, title: "Cites its sources" }));

      const moved = await agent.call("edit_plan", { id: ranked, capability: retrieval });
      assert.equal(moved.isError, false, moved.text);
      assert.match(moved.text, /Corrected contract "1\.2 · Ranks by recency"/, "past the Retrieval's numbered test");
      assert.match(moved.text, /Renumbered 2\.1 to 1\.2: rename its tests' titles to 1\.2/, moved.text);
      assert.doesNotMatch((await agent.call("edit_plan", { id: ranked, description: "Newest first" })).text, /Renumbered/, "an edit that moves nothing says nothing of a number");

      const increment = idOf(await agent.call("park_increment", { arc, title: "Citations move", objective: "Move them", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "moving citations" })).isError, false);
      const held = await agent.call("edit_plan", { id: cited, capability: retrieval });
      assert.match(held.text, new RegExp(`pending on increment ${increment}`), held.text);
      assert.match(held.text, /Its number 2\.2 is not its new capability's, so it takes that capability's next free number when the change applies/, held.text);
      assert.equal(((await library.get(cited))?.fields as { title: string }).title, "2.2 · Cites its sources", "the live contract is left alone until it applies");
    });
  });
});

test("9.34 · plan_edge on a link the story already has answers with that edge by title, not a refusal", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const identity = idOf(await agent.call("plan_capability", { story, title: "Caller identity", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "HTTP API", depends_on: [identity], ...FOUNDED }));
      const existing = (await library.projectTree()).stories[0]!.edges![0]!.id;

      const again = await agent.call("plan_edge", { from: api, to: identity, description: "Asks who is calling" });
      assert.notEqual(again.isError, true, again.text);
      assert.equal(again.data.id, existing, "the link the story has is the edge");
      assert.match(again.text, new RegExp(`"2 · HTTP API" already depends on "1 · Caller identity" through edge ${existing}.*plan_contract and edge ${existing}`), again.text);
      const edges = (await library.projectTree()).stories[0]!.edges!;
      assert.deepEqual(edges.map(({ id, description }) => ({ id, description })), [{ id: existing, description: "Asks who is calling" }], "no second edge, and the description is written on the one there is");
    });
  });
});

test("9.35 · edit_plan moving a contract says where it now sits and which test title proves it there", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const identity = idOf(await agent.call("plan_capability", { story, title: "Caller identity", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "HTTP API", depends_on: [identity], ...FOUNDED }));
      const edge = (await library.projectTree()).stories[0]!.edges![0]!.id;
      const unknown = idOf(await agent.call("plan_contract", { capability: identity, title: "Unknown user gets no content" }));

      const onEdge = await agent.call("edit_plan", { id: unknown, edge });
      assert.equal(onEdge.isError, false, onEdge.text);
      assert.match(onEdge.text, new RegExp(`Corrected contract "1\\.1 · Unknown user gets no content" \\(${unknown}\\): now on edge "2 · HTTP API" → "1 · Caller identity" \\(${edge}\\)\\. A test titled "1\\.1 · …", or named in proved_by, still proves it there under \`storytree health local\`\\.`), onEdge.text);
      assert.match(onEdge.text, /Its number 1\.1 is "1 · Caller identity"'s, not the link's: the link's own contracts take "2 · HTTP API"'s numbers, so retitle it with edit_plan if you want one of those\./, onEdge.text);

      const own = idOf(await agent.call("plan_contract", { capability: api, title: "Answers in JSON" }));
      const ownOnEdge = await agent.call("edit_plan", { id: own, edge });
      assert.match(ownOnEdge.text, new RegExp(`: now on edge "2 · HTTP API" → "1 · Caller identity" \\(${edge}\\)\\. A test titled "2\\.1 · …", or named in proved_by, still proves it there under \`storytree health local\`\\.`), ownOnEdge.text);
      assert.doesNotMatch(ownOnEdge.text, /Its number/, "a number that is the link's own is said to be fine by saying nothing of it");

      const back = await agent.call("edit_plan", { id: unknown, capability: api });
      assert.match(back.text, /now on capability "2 · HTTP API"/, back.text);
      assert.match(back.text, /A test titled "2\.\d+ · …", or named in proved_by, proves it there/, back.text);
    });
  });
});

test("9.37 · edit_plan moving a contract onto a link that leaves its part with no live contracts of its own names that part and says to plan its own behaviour contract or leave it bare knowingly; a move that leaves it contracts says nothing of it", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const identity = idOf(await agent.call("plan_capability", { story, title: "Caller identity", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "HTTP API", depends_on: [identity], ...FOUNDED }));
      const edge = (await library.projectTree()).stories[0]!.edges![0]!.id;
      const unknown = idOf(await agent.call("plan_contract", { capability: identity, title: "Unknown user gets no content" }));
      const known = idOf(await agent.call("plan_contract", { capability: identity, title: "Known user gets their content" }));
      const bare = /now has no contracts of its own/;

      const kept = await agent.call("edit_plan", { id: unknown, edge });
      assert.equal(kept.isError, false, kept.text);
      assert.doesNotMatch(kept.text, bare, "a part left a contract of its own is said nothing of");
      const left = await agent.call("edit_plan", { id: known, edge });
      assert.match(left.text, new RegExp(`if you want one of those\\. "1 · Caller identity" \\(${identity}\\) now has no contracts of its own: plan its own behaviour contract \\(plan_contract\\), or leave it bare knowingly\\.$`), left.text);
      assert.doesNotMatch((await agent.call("edit_plan", { id: known, capability: api })).text, bare, "only a move onto a link says it");
    });
  });
});

test("6.108 a tool that writes a library takes project, arc or increment, at least one: naming none is refused saying what to pass, and the write lands in the library named, an arc's own found across the folder's factory's circle, while a project outside it is refused (ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const [productName, outsideName] = [uniqueProjectName(), uniqueProjectName()];
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      await storytree.openProject(outsideName);
      const theirArc = (await product.createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" })).id;
      await withAgent(folder, claudeCode("writer", { extensions: [librarianTools()] }), async (agent) => {
        const schema = (tool: string) => agent.inputSchema(tool).then((one) => Object.keys((one.properties ?? {}) as object));
        for (const tool of ["plan_arc", "park_increment", "write_note", "raise_question"]) {
          const keys = await schema(tool);
          assert.deepEqual(["arc", "increment", "project"].filter((key) => !keys.includes(key)), [], `${tool} takes where it writes`);
        }
        assert.equal((await schema("show_plan")).includes("arc"), false, "a read takes no place to write");

        const arcAsked = { title: "Launch", intent: "Ship the site", end_state: "It is live" };
        const unnamed = await agent.callExactly("plan_arc", arcAsked);
        assert.equal(unnamed.isError, true);
        assert.match(unnamed.text, new RegExp(`names where it goes.*give project.*this folder's is "${project}".*arc or the increment`));
        const others = {
          link: { from: "principle_000000000000", to: "decision_000000000000" },
          supersede: { olds: ["decision_000000000000"], successor: "decision_111111111111" },
          correct: { id: "decision_000000000000", fields: { title: "Better" } },
          annotate: { target: "decision_000000000000", by: "decision_111111111111", note: "narrowed" },
          retire: { id: "principle_000000000000", reason: "finished" },
          graduate: { memory: "memory.md", kind: "principle", fields: {} },
          pin: { on: "capability_000000000000", icon: "cache", label: "A cache", evidence: "cache.ts:1" },
          retire_pin: { id: "pin_000000000000", reason: "stale" },
          report: { contract: "contract_000000000000", result: "red" },
        };
        for (const [tool, args] of Object.entries(others)) {
          const refused = await agent.callExactly(tool, args);
          assert.equal(refused.isError, true, tool);
          assert.match(refused.text, /names where it goes/, `${tool}: ${refused.text}`);
        }
        const note = await agent.callExactly("write_note", { kind: "decision", title: "Email first", text: "Signing up by email" });
        assert.equal(note.isError, true, "a declared verb that writes is refused the same");
        assert.match(note.text, /names where it goes/);

        const own = idOf(await agent.callExactly("plan_arc", { ...arcAsked, project }));
        assert.equal((await library.get(own))?.type, "arc", "naming the folder's own project writes there");
        const theirs = idOf(await agent.callExactly("plan_arc", { ...arcAsked, title: "Their launch", project: productName }));
        assert.equal((await product.get(theirs))?.type, "arc", "naming a project its factory builds writes in its library");
        assert.equal(await library.get(theirs), null);
        const onTheirs = idOf(await agent.callExactly("park_increment", { arc: theirArc, title: "Home page", objective: "Build it", body: "Red then green" }));
        assert.equal((await product.get(onTheirs))?.type, "increment", "an arc carries its project: the tool's own arc input names the place");
        const closed = await agent.callExactly("close_increment", { increment: onTheirs, disposition: "withdrawn", note: "not needed" });
        assert.equal(closed.isError, false, closed.text);

        const outside = await agent.callExactly("plan_arc", { ...arcAsked, project: outsideName });
        assert.equal(outside.isError, true);
        assert.match(outside.text, new RegExp(outsideName));
        const mismatched = await agent.callExactly("park_increment", { arc: theirArc, project, title: "Elsewhere", objective: "Build it", body: "Red then green" });
        assert.equal(mismatched.isError, true);
        assert.match(mismatched.text, new RegExp(`Project "${project}" holds no arc ${theirArc}`));
        const unknown = await agent.callExactly("set_wait", { waiter: "increment_000000000000", increment: "increment_000000000000", for: "owner", note: "sign in", why: "unblocks it" });
        assert.equal(unknown.isError, true);
        assert.match(unknown.text, /No library this folder reads holds increment increment_000000000000/);
      });
      const called = await log.lines(project, { kinds: ["tool-called"], omit: ["transcript"] });
      assert.ok(called.some((line) => line.kind === "tool-called" && line.tool === "park_increment"), "the folder's project still records the session's calls");
    } finally {
      await storytree.close();
      await dropTestProjects([productName, outsideName]);
    }
  });
});

test("9.48 · Given another live session claims a capability, when plan_contract, edit_plan or retire_from_plan writes a contract on it, then the tool is refused naming the holder's session and the capability, and nothing is written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (holder) => {
      const { capability } = await planned(holder);
      const kept = idOf(await holder.call("plan_contract", { capability, title: "Accepts a valid address" }));
      assert.equal((await holder.call("claim", { capability, reason: "rewording the form's contracts" })).isError, false);
      const contracts = async (): Promise<string[]> => (await library.list("contract")).map(({ id }) => id).sort();
      const keptHistory = await library.history({ id: kept });

      await withAgent(folder, claudeCode("claude-2"), async (other) => {
        for (const [tool, input] of [
          ["plan_contract", { capability, title: "Rejects a blank address" }],
          ["edit_plan", { id: kept, title: "Accepts any address" }],
          ["retire_from_plan", { id: kept, reason: "overtaken" }],
        ] as const) {
          const refused = await other.call(tool, input);
          assert.equal(refused.isError, true, `${tool} by another session is refused: ${refused.text}`);
          assert.ok(refused.text.includes("claude-1") && refused.text.includes(capability), `${tool}'s refusal names the holder and the capability: ${refused.text}`);
        }
      });
      assert.deepEqual(await contracts(), [kept], "no contract was planned");
      assert.deepEqual(await library.history({ id: kept }), keptHistory, "the contract was neither edited nor retired");

      const own = idOf(await holder.call("plan_contract", { capability, title: "Rejects a blank address" }));
      assert.deepEqual(await contracts(), [kept, own].sort(), "the holder's own contract is planned");
    });
  });
});

test("9.48 · Given another live session claims a capability in another project's library, when plan_contract, edit_plan or retire_from_plan with project <another> writes a contract on it, called from a folder whose project is not that one, then the tool is refused naming the holder's session and the capability, and nothing is written (ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const productName = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      const story = await product.addStory({ title: "Sign up" });
      const capability = (await product.addCapability({ story: story.id, title: "Email form" })).id;
      const kept = (await product.addContract({ capability, title: "Accepts a valid address" })).id;
      assert.equal((await claim({ log, library: product, project: productName, session: "claude-1", harness: "claude-code" }, capability, "rewording the form's contracts")).ok, true);
      const contracts = async (): Promise<string[]> => (await product.list("contract")).map(({ id }) => id).sort();
      const keptHistory = await product.history({ id: kept });

      await withAgent(folder, claudeCode("claude-2"), async (other) => {
        for (const [tool, input] of [
          ["plan_contract", { capability, title: "Rejects a blank address", project: productName }],
          ["edit_plan", { id: kept, title: "Accepts any address", project: productName }],
          ["retire_from_plan", { id: kept, reason: "overtaken", project: productName }],
        ] as const) {
          const refused = await other.call(tool, input);
          assert.equal(refused.isError, true, `${tool} by another session is refused: ${refused.text}`);
          assert.match(refused.text, new RegExp(`is on capability ${capability}, and live session claude-1 holds it`), `${tool}: ${refused.text}`);
        }
      });
      assert.deepEqual(await contracts(), [kept], "no contract was planned");
      assert.deepEqual(await product.history({ id: kept }), keptHistory, "the contract was neither edited nor retired");
    } finally {
      await storytree.close();
      await dropTestProjects([productName]);
    }
  });
});
