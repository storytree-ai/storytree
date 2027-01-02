import assert from "node:assert/strict";
import { test } from "node:test";
import { roundDue, worklist } from "@storytree/library/librarian";
import { z } from "zod";
import type { ToolExtension } from "./index.js";
import { CARD_WORD_BUDGET, cardWords } from "../instructions/habits.js";
import { claim, readClaims } from "@storytree/session-management";
import { workRecords } from "@storytree/work-records";
import { claudeCode, codex, idOf, withAgent } from "../testing/agent.js";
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

test("10.82 · edit_plan on an increment another live session holds refuses a body rewrite and a capabilities list dropping one, naming the holder, with nothing written; append_body, an added capability and the holder's own edit go through", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("holder"), async (holder) => {
      await withAgent(folder, claudeCode("contender"), async (agent) => {
        const { arc, story } = await planned(agent);
        const form = idOf(await agent.call("plan_capability", { story, title: "Form", ...FOUNDED }));
        const mail = idOf(await agent.call("plan_capability", { story, title: "Welcome mail", ...FOUNDED }));
        const page = idOf(await agent.call("plan_capability", { story, title: "Thanks page", ...FOUNDED }));
        const increment = idOf(await agent.call("park_increment", { arc, title: "Welcome mail", objective: "Send it", body: "Red then green", capabilities: [form, mail] }));
        assert.equal((await holder.call("claim", { increment, reason: "driving the welcome mail" })).isError, false);
        const fieldsOf = async () => (await library.get(increment))?.fields as { body?: string; capabilities?: string[] };

        const history = await library.history({ id: increment });
        for (const change of [{ body: "Something else entirely" }, { capabilities: [mail] }, { capabilities: [] }]) {
          const refused = await agent.call("edit_plan", { id: increment, ...change });
          assert.equal(refused.isError, true, `${JSON.stringify(change)} is refused: ${refused.text}`);
          assert.ok(refused.text.includes("holder") && refused.text.includes(increment), refused.text);
        }
        assert.deepEqual(await library.history({ id: increment }), history, "nothing was written");

        const added = await agent.call("edit_plan", { id: increment, capabilities: [form, mail, page] });
        assert.equal(added.isError, false, added.text);
        assert.deepEqual((await fieldsOf()).capabilities, [form, mail, page]);
        const appended = await agent.call("edit_plan", { id: increment, append_body: "Then a second pass" });
        assert.equal(appended.isError, false, appended.text);
        assert.ok((await fieldsOf()).body!.startsWith("Red then green") && (await fieldsOf()).body!.includes("Then a second pass"));

        const own = await holder.call("edit_plan", { id: increment, body: "The holder's rewrite", capabilities: [mail] });
        assert.equal(own.isError, false, own.text);
        assert.equal((await fieldsOf()).body, "The holder's rewrite");
        assert.deepEqual((await fieldsOf()).capabilities, [mail]);
      });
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
      assert.deepEqual(await workRecords(library).waitHolds(confirm), []);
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
      assert.deepEqual((await workRecords(library).waitsFor(install)).map(({ why, rank }) => ({ why, rank })), [{ why: "it unblocks the work", rank: 2 }]);
      assert.equal((await agent.call("set_wait", { waiter: install, for: "event", note: "the next release build", check_back: tomorrow })).isError, false);
      const refused = await agent.call("claim", { increment: install, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.ok(refused.text.includes("run the NSIS install on the old laptop") && refused.text.includes("the next release build"), refused.text);

      assert.equal((await agent.call("clear_wait", { waiter: install, for: "owner", reason: "he ran the install" })).isError, false);
      assert.equal((await agent.call("clear_wait", { waiter: install, for: "event", reason: "the release build is out" })).isError, false);
      assert.deepEqual(await workRecords(library).waitsFor(install), []);
      assert.equal((await agent.call("claim", { increment: install, reason: "driving it" })).isError, false);

      const signIn = idOf(await agent.call("park_increment", { arc, title: "Sign in", objective: "Sign in to the store", body: "Once the owner has an account" }));
      assert.equal((await agent.call("set_wait", { waiter: signIn, for: "owner", note: "make the store account", why: "it unblocks the work" })).isError, false);
      const finishing = await agent.call("clear_wait", { waiter: signIn, for: "owner", claim: "finishing the sign-in" });
      assert.equal(finishing.isError, false, finishing.text);
      assert.deepEqual(await workRecords(library).waitsFor(signIn), []);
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
        for (const cover of await library.frontCovers(id)) await library.editNote(cover.id, { frontCoverOf: story }, { read: { frontCoverOf: (cover.fields as { frontCoverOf?: string[] }).frontCoverOf } });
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
      assert.equal((await workRecords(library).arcView(arc))?.arc.id, arc, "the arc is not retired");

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
      assert.deepEqual(await workRecords(library).heldOnQuestion(welcome), [question]);

      const refused = await agent.call("claim", { increment: welcome, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /waiting on the owner/);

      const settled = await agent.call("settle_question", { question, answer: "Mailgun: its API is the simplest" });
      assert.equal(settled.isError, false, settled.text);
      assert.match(settled.text, new RegExp(`Released "Welcome email" \\(${welcome}\\)`));
      assert.deepEqual(settled.data.released, [{ id: welcome, title: "Welcome email" }]);
      assert.equal((await workRecords(library).arcView(arc))?.questions.find((one) => one.id === question)?.fields.answer, "Mailgun: its API is the simplest");
      assert.deepEqual(await workRecords(library).heldOnQuestion(welcome), [], "his answer released it");
      assert.equal((await agent.call("claim", { increment: welcome, reason: "driving it" })).isError, false);

      const receipt = await park("Receipt email");
      const wrong = idOf(await agent.call("raise_question", { ...asked, title: "Asked in error", holds: [receipt] }));
      assert.deepEqual(await workRecords(library).heldOnQuestion(receipt), [wrong]);
      const retired = await agent.call("retire_question", { question: wrong, reason: "asked in error" });
      assert.equal(retired.isError, false, retired.text);
      assert.match(retired.text, new RegExp(`Released ${receipt}`));
      assert.deepEqual(retired.data.released, [receipt]);
      assert.equal((await workRecords(library).arcView(arc))?.questions.some((one) => one.id === wrong), false, "retired");
      assert.deepEqual(await workRecords(library).heldOnQuestion(receipt), [], "no longer held");
      assert.equal((await agent.call("claim", { increment: receipt, reason: "driving it" })).isError, false);

      const notAQuestion = await agent.call("retire_question", { question: welcome, reason: "asked in error" });
      assert.equal(notAQuestion.isError, true);
      assert.match(notAQuestion.text, /not a question/);
    });
  });
});

test("11.8 · present_question refuses an open question never prepped, or reworded since its prep, saying it waits for its assistant prep rather than that another session has it, and open shows no presenting mark", async () => {
  await withProject(async ({ folder, library, log, project }) => {
    await log.append(project, { session: "claude-a", harness: "claude-code", source: "hook", kind: "session-started" });
    await withAgent(folder, claudeCode("claude-a"), async (agent) => {
      const { arc } = await planned(agent);
      const raise = async () => idOf(await agent.call("raise_question", { arc, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" }));
      const unprepared = await raise();
      const reworded = await raise();
      await workRecords(library).predictQuestion(reworded, { pick: 1, confidence: "high", why: "Simplest" });
      await workRecords(library).prepQuestion(reworded, { stance: "agrees" });
      await workRecords(library).editQuestion(reworded, { context: "Both work here, and SES is already set up" });

      for (const question of [unprepared, reworded]) {
        const refused = await agent.call("present_question", { question });
        assert.equal(refused.isError, true, refused.text);
        assert.match(refused.text, /waits for its assistant prep/);
        assert.doesNotMatch(refused.text, /being put to the owner by/);
        const opened = await agent.call("open", { id: question });
        assert.equal(opened.isError, false, opened.text);
        assert.doesNotMatch(opened.text, /Being put to the owner/);
      }
    });
  });
});

test("11.8 present_question marks a question as being put to the owner by the calling session; another live session is refused, naming it, and open flags it; done frees it, and a settled question is refused", async () => {
  await withProject(async ({ folder, library, log, project }) => {
    for (const session of ["claude-a", "claude-b"]) await log.append(project, { session, harness: "claude-code", source: "hook", kind: "session-started" });
    await withAgent(folder, claudeCode("claude-a"), async (a) => {
      await withAgent(folder, claudeCode("claude-b"), async (b) => {
        const { arc } = await planned(a);
        const question = idOf(await a.call("raise_question", { arc, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" }));
        await workRecords(library).predictQuestion(question, { pick: 1, confidence: "high", why: "Simplest" });
        await workRecords(library).prepQuestion(question, { stance: "agrees" });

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
      assert.deepEqual(await workRecords(library).heldOnQuestion(welcome), [question]);
      const refused = await agent.call("claim", { increment: welcome, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /waiting on the owner/);
    });
  });
});

test("10.12 park_increment parks an increment born waiting on another increment, so a claim on it is refused naming its blocker until that lands; a blocker that is neither a live increment nor a live capability is refused with nothing parked", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const mailer = idOf(await agent.call("park_increment", { arc, title: "Mailer", objective: "Send mail", body: "Red then green" }));
      const welcome = idOf(await agent.call("park_increment", { arc, title: "Welcome email", objective: "Send it", body: "Red then green", waits_on: [{ increment: mailer, reason: "sends through it" }] }));
      assert.deepEqual(await workRecords(library).waitHolds(welcome), [{ on: mailer, reason: "sends through it", forGood: false }]);
      const refused = await agent.call("claim", { increment: welcome, reason: "driving it" });
      assert.equal(refused.isError, true);
      assert.match(refused.text, new RegExp(`waits on ${mailer} \\(sends through it\\)`));

      const before = (await workRecords(library).arcView(arc))?.increments.length;
      const broken = await agent.call("park_increment", { arc, title: "Bounces", objective: "Handle them", body: "Red then green", waits_on: [{ increment: arc, reason: "?" }] });
      assert.equal(broken.isError, true);
      assert.equal((await workRecords(library).arcView(arc))?.increments.length, before, "nothing parked");
    });
  });
});

test("10.83 · queue_increment with waits_on naming a capability queues an increment born waiting on that capability's claim, refused while another session holds it and claimable once released; its listed waits_on description names both an increment and a capability's claim", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("holding"), async (holder) => {
      await withAgent(folder, claudeCode("queueing"), async (agent) => {
        const { arc, capability } = await planned(holder);
        const held = await holder.call("claim", { capability, reason: "building the form" });
        assert.equal(held.isError, false, held.text);

        const welcome = idOf(await agent.call("queue_increment", { arc, title: "Welcome email", objective: "Send it", body: "Red then green", waits_on: [{ increment: capability, reason: "changes the same form" }] }));
        assert.deepEqual((await workRecords(library).waitHolds(welcome)).map(({ on, reason, forGood, claim }) => ({ on, reason, forGood, claim })), [{ on: capability, reason: "changes the same form", forGood: false, claim: true }]);
        const refused = await agent.call("claim", { increment: welcome, reason: "driving it" });
        assert.equal(refused.isError, true, refused.text);
        assert.match(refused.text, new RegExp(`waits on ${capability} \\(changes the same form\\)`));

        const released = await holder.call("release", { capability });
        assert.equal(released.isError, false, released.text);
        const claimed = await agent.call("claim", { increment: welcome, reason: "driving it" });
        assert.equal(claimed.isError, false, claimed.text);

        const waitsOn = ((await agent.inputSchema("queue_increment")).properties as { waits_on: { description: string; items: { properties: { increment: { description: string } } } } }).waits_on;
        assert.match(waitsOn.description, /increment/i);
        assert.match(waitsOn.description, /capability.*claim|claim.*capability/i);
        assert.match(waitsOn.items.properties.increment.description, /increment/i);
        assert.match(waitsOn.items.properties.increment.description, /capability/i);
      });
    });
  });
});

test("10.17 park_increment parks an increment born waiting for the owner with its note, why and any rank, so a claim on it is refused until the wait is cleared", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const parking = new Date().toISOString();
      const install = idOf(await agent.call("park_increment", { arc, title: "Real install", objective: "Install it", body: "Run it on the old laptop", wait_for_owner: "power on the old laptop", wait_for_owner_why: "it unblocks the work", wait_for_owner_rank: 3 }));
      const stamp = String((await workRecords(library).waitsFor(install))[0]?.reviewed);
      assert.match(stamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/, `stamped with the instant of the write, not only its day: ${stamp}`);
      assert.ok(stamp >= parking && stamp <= new Date().toISOString(), `${stamp} is the instant of the write, at or after ${parking}`);
      assert.deepEqual(await workRecords(library).waitsFor(install), [{ releaser: "owner", note: "power on the old laptop", why: "it unblocks the work", rank: 3, reviewed: stamp, holds: true }]);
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
      for (const fields of [{ kind: "definition", term: "Delivery", meaning: "Verify the sender" }, { kind: "decision", title: "Mailgun", text: "One mailer", whole_project: true }, { kind: "definition", term: "Sender", meaning: "The mail domain" }]) {
        const id = await write("write_note", fields);
        await write("correct_note", { id, ...(fields.kind === "definition" ? { meaning: "The verified domain" } : { text: "Verify the domain" }) });
      }
      const friction = await write("record_friction", { title: "Slow mail", description: "Delay", statement: "Timeout", evidence: "src/mail.ts: Error", impact: "Delayed signup" });
      await write("reinforce", { friction, evidence: "#82: Timeout again" });
      await write("record_resteer", { title: "Simpler", description: "Less UI", doing: "Many fields", redirect: "Just email", evidence: '"Use just email"', disposition: "taste", "judged-by": "owner" });
      for (const cover of await library.frontCovers(capability)) await library.editNote(cover.id, { frontCoverOf: story }, { read: { frontCoverOf: (cover.fields as { frontCoverOf?: string[] }).frontCoverOf } });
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
