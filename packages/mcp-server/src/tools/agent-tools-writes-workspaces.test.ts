import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Library } from "@storytree/library";
import { recordFriction, route } from "@storytree/friction";
import { claim, readClaims } from "@storytree/session-management";
import { claudeCode, codex, idOf, withAgent } from "../testing/agent.js";
import { git, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { FOUNDED, planned, withProject } from "../testing/tool-world.js";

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

const WORDS_HEADING = (under = "") => new RegExp(`^ranked by words: the embedding model is switched off.*; the records holding every word of "courier pigeon"${under}:$`);

async function courierLibrary(library: Library) {
  const dovecote = await library.defineTerm({ term: "Dovecote", meaning: "A courier pigeon house" });
  const story = await library.addStory({ title: "Sign up", description: "Sends a courier pigeon" });
  const email = await library.addCapability({ story: story.id, title: "Email", description: "Courier by pigeon" });
  const confirmation = await library.addContract({ capability: email.id, title: "Confirmation goes out by courier pigeon", description: "Sent once" });
  const unreliable = await library.addContract({ capability: email.id, title: "Courier pigeons are unreliable", description: "Birds get lost" });
  const relay = await library.addContract({ capability: email.id, title: "Pigeon courier relay", description: "Hands over mail" });
  const reset = await library.addCapability({ story: story.id, title: "Reset", description: "Password reset" });
  const resetRelay = await library.addContract({ capability: reset.id, title: "Courier pigeon relay in reset", description: "Same relay" });
  return { dovecote, story, email, confirmation, unreliable, relay, reset, resetRelay };
}

test("13.6 search_notes answers with the library's ranked search grouped in the line-free form, its exact text pinned on a fixed library: a heading per branch naming its story and capability in full with ids and counts, records flush left with their hit counts, no explanation line, and says why when it fell back to words", async () => {
  await withProject(async ({ folder, library }) => {
    const { dovecote, story, email, confirmation } = await courierLibrary(library);

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const answer = await agent.call("search_notes", { query: "courier pigeon", limit: 4 });

      assert.equal(answer.isError, false, answer.text);
      const [heading, ...lines] = answer.text.split("\n");
      assert.match(heading!, WORDS_HEADING());
      assert.deepEqual(lines, [
        "on no story or capability (1 shown, 2 hits, +0 more)",
        `"Dovecote" (${dovecote.id}): A courier pigeon house  hits 2`,
        `${story.fields.title} ${story.id}, on the story itself (story: 3 shown, 6 hits, +2 more; on the story itself: 1 shown, 2 hits, +0 more)`,
        `"${story.fields.title}" (${story.id}): Sends a courier pigeon  hits 2`,
        `${story.fields.title} ${story.id} > ${email.fields.title} ${email.id} (story: 3 shown, 6 hits, +2 more; capability: 2 shown, 4 hits, +1 more)`,
        `"${email.fields.title}" (${email.id}): Courier by pigeon  hits 2`,
        `"${confirmation.fields.title}" (${confirmation.id}): Sent once  hits 2`,
      ]);
      const notes = answer.data.notes as { id: string; hits: number; story?: string; capability?: string }[];
      assert.deepEqual(
        notes.map(({ id, hits, story, capability }) => ({ id, hits, story, capability })).sort((a, b) => a.id.localeCompare(b.id)),
        [
          { id: dovecote.id, hits: 2, story: undefined, capability: undefined },
          { id: story.id, hits: 2, story: story.id, capability: undefined },
          { id: email.id, hits: 2, story: story.id, capability: email.id },
          { id: confirmation.id, hits: 2, story: story.id, capability: email.id },
        ].sort((a, b) => a.id.localeCompare(b.id)),
      );
      assert.equal(notes.length, 4);
    });
  });
});

test("13.6 search_notes with `projects` puts the grouped answer under each named project's prefix, every hit in the data carrying its project", async () => {
  await withProject(async ({ folder, project, library }) => {
    const { dovecote, story, email, confirmation } = await courierLibrary(library);

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const answer = await agent.call("search_notes", { query: "courier pigeon", limit: 4, projects: [project] });

      assert.equal(answer.isError, false, answer.text);
      const [prefix, heading, ...lines] = answer.text.split("\n");
      assert.equal(prefix, `project ${project}:`);
      assert.match(heading!, WORDS_HEADING());
      assert.deepEqual(lines, [
        "on no story or capability (1 shown, 2 hits, +0 more)",
        `"Dovecote" (${dovecote.id}): A courier pigeon house  hits 2`,
        `${story.fields.title} ${story.id}, on the story itself (story: 3 shown, 6 hits, +2 more; on the story itself: 1 shown, 2 hits, +0 more)`,
        `"${story.fields.title}" (${story.id}): Sends a courier pigeon  hits 2`,
        `${story.fields.title} ${story.id} > ${email.fields.title} ${email.id} (story: 3 shown, 6 hits, +2 more; capability: 2 shown, 4 hits, +1 more)`,
        `"${email.fields.title}" (${email.id}): Courier by pigeon  hits 2`,
        `"${confirmation.fields.title}" (${confirmation.id}): Sent once  hits 2`,
      ]);
      assert.deepEqual((answer.data.notes as { project: string }[]).map((note) => note.project), [project, project, project, project]);
    });
  });
});

test("13.6 search_notes takes `under`, a story or capability id, keeping only that branch's records with the limit and counts applied inside it, and refuses an id that is neither", async () => {
  await withProject(async ({ folder, library }) => {
    const { dovecote, story, email, confirmation, reset } = await courierLibrary(library);

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const narrow = await agent.call("search_notes", { query: "courier pigeon", under: email.id, limit: 2 });

      assert.equal(narrow.isError, false, narrow.text);
      const [heading, ...lines] = narrow.text.split("\n");
      assert.match(heading!, WORDS_HEADING(` under ${email.id}`));
      assert.deepEqual(lines, [
        `${story.fields.title} ${story.id} > ${email.fields.title} ${email.id} (story: 2 shown, 4 hits, +1 more; capability: 2 shown, 4 hits, +1 more)`,
        `"${email.fields.title}" (${email.id}): Courier by pigeon  hits 2`,
        `"${confirmation.fields.title}" (${confirmation.id}): Sent once  hits 2`,
      ]);

      const wide = await agent.call("search_notes", { query: "courier pigeon", under: story.id });
      assert.equal(wide.isError, false, wide.text);
      assert.ok(!wide.text.includes(dovecote.id), wide.text);
      assert.ok(wide.text.includes(`${story.fields.title} ${story.id} > ${reset.fields.title} ${reset.id}`), wide.text);
      assert.ok(wide.text.split("\n").some((line) => line.startsWith(`${story.fields.title} ${story.id}, on the story itself (story: 6 shown, 11 hits, +0 more;`)), wide.text);

      for (const neither of [dovecote.id, confirmation.id, "capability_000000000000"]) {
        const refused = await agent.call("search_notes", { query: "courier pigeon", under: neither });
        assert.equal(refused.isError, true, refused.text);
        assert.ok(refused.text.includes(`under takes a story or capability id; ${neither} is neither`), refused.text);
      }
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
      const wordsOf = async (id: string) => (await workRecords(library).arcView(arc))?.questions.find((one) => one.id === id)?.fields;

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
      const unbuiltOf = async () => (await workRecords(library).arcView(arc))?.questions.find((one) => one.id === question)?.fields.unbuilt;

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

      const before = (await workRecords(library).arcView(arc))?.questions.length;
      const refused = await agent.call("raise_question", { ...asked, links: [arc] });
      assert.equal(refused.isError, true);
      assert.match(refused.text, /arc/);
      assert.equal((await workRecords(library).arcView(arc))?.questions.length, before, "nothing was raised");
    });
  });
});

test("10.25 · raise_question takes replaces and answers and the raised question carries them", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const asked = { arc, title: "Which mailer?", stakes: "Cost", statement: "Send through Mailgun or SES?", context: "Both work here", options: "Mailgun; SES" };
      const earlier = await agent.call("raise_question", asked);
      assert.equal(earlier.isError, false, earlier.text);
      const fyi = await workRecords(library).recordFyi({ title: "A pull request opened", what: "It is open", about: "PR #31", by: "watcher" });
      const note = "voice.note_0123456789ab";

      const raised = await agent.call("raise_question", { ...asked, replaces: [idOf(earlier), fyi.id], answers: note });
      assert.equal(raised.isError, false, raised.text);
      const fields = (await library.get(idOf(raised)))?.fields as { replaces?: string[]; answers?: string } | undefined;
      assert.deepEqual([fields?.replaces, fields?.answers], [[idOf(earlier), fyi.id], note]);
    });
  });
});

test("13.5 open on a contract shows it whole: its title, its description and the capability it belongs to; open on a question reads it whole with the increments held on it; an arc is still refused readably", async () => {
  await withProject(async ({ folder, library }) => {
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ title: "Postcode form", story: story.id });
    const contract = await library.addContract({ title: "Rejects a postcode with letters only", capability: capability.id, description: "A bad postcode is refused" });
    const arc = await workRecords(library).createArc({ title: "Signup release", intent: "Ship signup", endState: "Signup live" });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const opened = await agent.call("open", { id: contract.id });

      assert.equal(opened.isError, false);
      assert.match(opened.text, /Contract "1\.1 · Rejects a postcode with letters only" \(contract_\w+\):\nA bad postcode is refused/);
      assert.match(opened.text, new RegExp(`Capability "1 · Postcode form" \\(${capability.id}\\)`));
      assert.deepEqual(opened.data.contract, { id: contract.id, title: "1.1 · Rejects a postcode with letters only", description: "A bad postcode is refused", capability: { id: capability.id, title: "1 · Postcode form" } });

      const held = await workRecords(library).addIncrement({ arc: arc.id, title: "Signup email", objective: "Send it", body: "Red then green" });
      const question = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which mailer?", stakes: "Cost and deliverability", statement: "Send through Mailgun or SES?", context: "Both work here", options: "Mailgun; SES", recommendation: "Mailgun" });
      await workRecords(library).editIncrement(held.id, { heldOn: [question.id] });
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
      const ids = async (on: string) => (await workRecords(library).arcView(on))?.increments.map((one) => one.id) ?? [];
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
      const completed = (await workRecords(library).arcView(closedArc))?.increments.find(({ id }) => id === done);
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
      assert.deepEqual(await workRecords(library).heldOnQuestion(welcome), [question], "its holders still wait on it");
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
      const fix = (await workRecords(library).addIncrement({ arc, title: "Retry mail", objective: "Retry", body: "Red then green", remedies: [first.id] })).id;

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
      const parkedOn = async () => (await workRecords(library).arcView(arc))?.increments.length;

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
      const fix = (await workRecords(library).addIncrement({ arc, title: "Retry mail", objective: "Retry", body: "Red then green", remedies: [first.id] })).id;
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
