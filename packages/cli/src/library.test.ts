// Capability 3 · Library
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { LIBRARY_FAMILIES } from "@storytree/library/commands";

import { parseArgs } from "./args.js";
import type { Context } from "./door.js";
import { family } from "./mount.js";
import { BuiltCommand, inWorld } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

test("3.12 · phrase returns complete JSON records, selections and a continuation without trimming the phrase", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const phrase = "  Exact phrase  ";
    const first = await library.defineTerm({ term: "First", meaning: phrase });
    const second = await library.defineTerm({ term: "Second", meaning: phrase });
    await library.defineTerm({ term: phrase, meaning: "Wrong field" });
    await library.addStory({ title: phrase });
    await library.defineTerm({ term: "Wrong spacing", meaning: phrase.trim() });
    const args = ["library", "phrase", phrase, "--kind", "definition", "--kind", "decision", "--field", "meaning", "--field", "text", "--limit", "1"];
    const ran = await world.run(args);
    assert.equal(ran.code, 0, ran.stderr);
    const page = JSON.parse(ran.stdout);
    const expected = [first, second].sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(page, { records: [expected[0]], next: expected[0]!.id });
    const continued = await world.run([...args, "--after", page.next]);
    assert.equal(continued.code, 0, continued.stderr);
    assert.deepEqual(JSON.parse(continued.stdout), { records: [expected[1]] });
    const absent = await world.run(["library", "phrase", "no such phrase"]);
    assert.equal(absent.code, 0, absent.stderr);
    assert.deepEqual(JSON.parse(absent.stdout), { records: [] });
    for (const options of [["--limit", "101"], ["--limit", "1.5"], ["--kind", "bogus"]]) {
      const refused = await world.run(["library", "phrase", phrase, ...options]);
      assert.notEqual(refused.code, 0);
      assert.match(refused.stderr, /limit|kind/);
    }
  });
});

test("3.1 `read` returns the whole body", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const body = "First paragraph.\n\n" + "A long record keeps all of its words. ".repeat(80) + "\nLast paragraph.";
    const note = await library.defineTerm({ term: "Long record", meaning: body });
    const ran = await world.run(["library", "read", note.id]);
    assert.equal(ran.code, 0, ran.stderr);
    assert.ok(ran.stdout.includes(body), ran.stdout);
    assert.ok(ran.stdout.includes(note.id));
    const missing = await world.run(["library", "read", "definition_missing"]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /no record/);
  });
});

test("3.18 `library read <id> <id>…` prints every record named, whole, in one start; `--linked` adds each record their id lists name once; an id with no record refuses the read, naming each, and prints none", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const rule = await library.writeKnowledge("principle", { title: "Rule", description: "A rule", statement: "Rule statement", why: "Why", howToApply: "How" });
    const shared = await library.defineTerm({ term: "Shared", meaning: "Shared meaning" });
    const linked = await library.defineTerm({ term: "Linked", meaning: "Linked meaning", links: [shared.id] });
    const role = await library.writeKnowledge("agent", { title: "Mailer", description: "Sends mail", oneLine: "Sends mail", role: "Mailer", outcome: "Mail sent", rules: [rule.id], context: [shared.id, linked.id], tools: "Mailgun", workflow: "Send" });
    const other = await library.defineTerm({ term: "Other", meaning: "Other meaning", links: [shared.id] });

    const both = await world.run(["library", "read", role.id, other.id]);
    assert.equal(both.code, 0, both.stderr);
    for (const text of ["workflow: Send", "meaning: Other meaning"]) assert.ok(both.stdout.includes(text), both.stdout);
    assert.ok(both.stdout.indexOf(role.id) < both.stdout.indexOf(other.id), both.stdout);
    assert.ok(!both.stdout.includes("Shared meaning"), both.stdout);

    const sweep = await world.run(["library", "read", role.id, other.id, "--linked"]);
    assert.equal(sweep.code, 0, sweep.stderr);
    for (const text of ["workflow: Send", "meaning: Other meaning", "statement: Rule statement", "meaning: Linked meaning"]) assert.ok(sweep.stdout.includes(text), sweep.stdout);
    assert.equal(sweep.stdout.split("meaning: Shared meaning").length - 1, 1, sweep.stdout);

    const missing = await world.run(["library", "read", role.id, "definition_missing", "principle_missing"]);
    assert.equal(missing.code, 1);
    assert.equal(missing.stdout, "");
    for (const id of ["definition_missing", "principle_missing"]) assert.ok(missing.stderr.includes(id), missing.stderr);
  });
});

test("3.10 `read --field` prints one field exactly as stored, and refuses a field the record does not have", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const meaning = "  Indented first line.\n\nA trailing blank line and spaces follow.  \n\n";
    const target = await library.defineTerm({ term: "Target", meaning: "Linked" });
    const note = await library.defineTerm({ term: "Raw", meaning, links: [target.id] });
    const text = await world.run(["library", "read", note.id, "--field", "meaning"]);
    assert.equal(text.code, 0, text.stderr);
    assert.equal(text.stdout, meaning);
    const json = await world.run(["library", "read", note.id, "--field", "links"]);
    assert.equal(json.code, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout), [target.id]);
    const missing = await world.run(["library", "read", note.id, "--field", "answer"]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /\banswer\b/);
    for (const field of Object.keys(note.fields)) assert.ok(missing.stderr.includes(field), missing.stderr);
  });
});

test("3.22 `read --field --out` writes the one field to the file exactly as stored, whatever stdout carries, and --out alone is refused", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const meaning = "  Indented first line.\n\nA trailing blank line and spaces follow.  \n\n";
    const note = await library.defineTerm({ term: "Raw", meaning });
    const saved = await world.run(["library", "read", note.id, "--field", "meaning", "--out", "meaning.txt"]);
    assert.equal(saved.code, 0, saved.stderr);
    assert.equal(readFileSync(path.join(world.folder, "meaning.txt"), "utf8"), meaning);
    assert.ok(!saved.stdout.includes("Indented first line"), saved.stdout);
    const alone = await world.run(["library", "read", note.id, "--out", "whole.txt"]);
    assert.notEqual(alone.code, 0);
    assert.match(alone.stderr, /--field/);
    assert.ok(!existsSync(path.join(world.folder, "whole.txt")));
  });
});

test("3.2 `edit` changes only the named fields", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Sign up", description: "Visitors join" });
    const capability = await library.addCapability({ story: story.id, title: "Email" });
    const contract = await library.addContract({ capability: capability.id, title: "Sends mail" });
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" });
    const increment = await library.addIncrement({ arc: arc.id, title: "Form", objective: "Build it", body: "Email form" });
    const decision = await library.recordDecision({ title: "Mailer", text: "Mailgun", status: "accepted" });
    for (const record of [story, capability, contract, arc, increment, decision]) {
      const ran = await world.run(["library", "edit", record.id, "--title", "New title", "--project", world.project]);
      assert.equal(ran.code, 0, ran.stderr);
      assert.deepEqual((await library.get(record.id))?.fields, { ...record.fields, title: "New title" });
      assert.equal((await library.history({ id: record.id })).at(-1)?.actor, `person:${userInfo().username}`);
    }
    const definition = await library.defineTerm({ term: "Mailer", meaning: "Before", links: [decision.id] });
    const body = "A whole new body.\n\nKept as written.";
    writeFileSync(path.join(world.folder, "body.md"), body);
    const ran = await world.run(["library", "edit", definition.id, "--meaning", "@body.md", "--project", world.project]);
    assert.equal(ran.code, 0, ran.stderr);
    assert.deepEqual((await library.get(definition.id))?.fields, { ...definition.fields, meaning: body });
    writeFileSync(path.join(world.folder, "title.txt"), "\uFEFFSaved by PowerShell");
    const marked = await world.run(["library", "edit", definition.id, "--term", "@title.txt", "--project", world.project]);
    assert.equal(marked.code, 0, marked.stderr);
    assert.deepEqual((await library.get(definition.id))?.fields, { ...definition.fields, meaning: body, term: "Saved by PowerShell" });
  });
});

test("3.3 `new` without a required field is refused, naming it", async () => {
  await inWorld(command, async (world) => {
    const ran = await world.run(["library", "new", "story", "--description", "Visitors can sign up", "--project", world.project]);

    assert.equal(ran.code, 1);
    assert.match(ran.stderr, /\btitle\b/);
    assert.deepEqual((await (await world.library()).changesSince(0)).changes, []);
  });
});

test("3.4 `history` lists every write with its writer, including retirement", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const note = await library.defineTerm({ term: "History", meaning: "First\nparagraph", links: [] });
    await library.editNote(note.id, { meaning: 'Second: "quoted"' }, { actor: "person:Sam" });
    await library.retire(note.id, "Kept in a decision", { actor: "session:scribe" });
    const unrelated = await library.defineTerm({ term: "Unrelated", meaning: "Another record" }, { actor: "person:Elsewhere" });
    const ran = await world.run(["library", "history", note.id]);
    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /created.*writer not recorded/s);
    assert.match(ran.stdout, /updated.*person:Sam/s);
    assert.match(ran.stdout, /retired.*session:scribe.*Kept in a decision/s);
    const positions = (await library.history({ id: note.id })).map((entry) => {
      const at = ran.stdout.indexOf(entry.at);
      assert.ok(at >= 0, ran.stdout);
      return at;
    });
    assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
    assert.ok(!ran.stdout.includes(unrelated.id));
    assert.ok(!ran.stdout.includes("person:Elsewhere"));
    assert.doesNotMatch(ran.stdout, /fields:/);

    const detailed = await world.run(["library", "history", note.id, "--fields"]);
    assert.equal(detailed.code, 0, detailed.stderr);
    const snapshots = detailed.stdout.split("\n").filter((line) => line.startsWith("    fields: "))
      .map((line) => JSON.parse(line.slice("    fields: ".length)));
    assert.deepEqual(snapshots, [
      note.fields,
      { ...note.fields, meaning: 'Second: "quoted"' },
      { ...note.fields, meaning: 'Second: "quoted"' },
    ]);
    assert.equal(detailed.stdout.split("\n").filter((line) => !line.startsWith("    fields: ")).join("\n"), ran.stdout);
    const missing = await world.run(["library", "history", "definition_missing", "--fields"]);
    assert.equal(missing.code, 0, missing.stderr);
    assert.match(missing.stdout, /No history/);
  });
});

test("3.4 `history --fields` shows a contract's reported red then green after both writes", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "First build" });
    const capability = await library.addCapability({ story: story.id, title: "Build" });
    const contract = await library.addContract({ capability: capability.id, title: "It works" });
    await library.reportHealth(contract.id, "failing", { by: "session:builder", note: "Test went red" });
    await library.reportHealth(contract.id, "passing", { by: "session:builder", note: "Test went green" });

    const ran = await world.run(["library", "history", `health_${contract.id}_reported`, "--fields"]);
    assert.equal(ran.code, 0, ran.stderr);
    const snapshots = ran.stdout.split("\n").filter((line) => line.startsWith("    fields: "))
      .map((line) => JSON.parse(line.slice("    fields: ".length)));
    assert.deepEqual(snapshots.map(({ state, note }) => ({ state, note })), [
      { state: "failing", note: "Test went red" },
      { state: "passing", note: "Test went green" },
    ]);
    assert.ok(snapshots.every(({ column }) => column === "reported"));
  });
});

test("3.5 `list` shows only live records of the kind and filters by a field", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const accepted = await library.recordDecision({ title: "Mailer", text: "Mailgun", status: "accepted", loadBearing: true });
    const proposed = await library.recordDecision({ title: "Alternative", text: "SES", status: "proposed" });
    const retired = await library.recordDecision({ title: "Old", text: "SMTP", status: "accepted" });
    await library.retire(retired.id, "Not needed");
    const definition = await library.defineTerm({ term: "Another kind", meaning: "A definition" });
    const all = await world.run(["library", "list", "decision"]);
    assert.equal(all.code, 0, all.stderr);
    for (const id of [accepted.id, proposed.id]) assert.ok(all.stdout.includes(id), all.stdout);
    for (const id of [retired.id, definition.id]) assert.ok(!all.stdout.includes(id), all.stdout);
    const filtered = await world.run(["library", "list", "decision", "--where", "status=accepted", "--where", "loadBearing=true"]);
    assert.equal(filtered.code, 0, filtered.stderr);
    assert.ok(filtered.stdout.includes(accepted.id), filtered.stdout);
    assert.ok(!filtered.stdout.includes(proposed.id), filtered.stdout);
    const unknown = await world.run(["library", "list", "unknown-kind"]);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /unknown/i);
  });
});

test("3.20 `list friction` leaves out resolved and dismissed reports unless --all, saying how many, and `search` says each report's state", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const file = (title: string) => library.writeKnowledge("friction", { title, description: `${title}.`, statement: `${title}.`, evidence: "`pnpm seed` exit code 1", impact: "Work stops." });
    const open = await file("Seed refused open");
    const routed = await file("Seed refused routed");
    const resolved = await file("Seed refused resolved");
    const dismissed = await file("Seed refused dismissed");
    await library.editNote(routed.id, { route: "tool", routeReason: "Build it" });
    await library.editNote(resolved.id, { route: "tool", routeReason: "Built it", dischargedBy: "#4" });
    await library.editNote(dismissed.id, { route: "nothing", routeReason: "A one-off" });

    const shown = await world.run(["library", "list", "friction"]);
    assert.equal(shown.code, 0, shown.stderr);
    for (const { id } of [open, routed]) assert.ok(shown.stdout.includes(id), shown.stdout);
    for (const { id } of [resolved, dismissed]) assert.ok(!shown.stdout.includes(id), shown.stdout);
    assert.match(shown.stdout, /2 settled \(resolved or dismissed\) left out; --all lists them/);

    const all = await world.run(["library", "list", "friction", "--all"]);
    assert.equal(all.code, 0, all.stderr);
    for (const { id } of [open, routed, resolved, dismissed]) assert.ok(all.stdout.includes(id), all.stdout);
    assert.doesNotMatch(all.stdout, /left out/);
    const asked = await world.run(["library", "list", "friction", "--where", "state=resolved"]);
    assert.ok(asked.stdout.includes(resolved.id), "a filter on the state is answered as asked");

    const found = await world.run(["library", "search", "refused", "--kind", "friction", "--limit", "10"]);
    assert.equal(found.code, 0, found.stderr);
    for (const [{ id }, state] of [[open, "open"], [routed, "routed"], [resolved, "resolved"], [dismissed, "dismissed"]] as const) {
      assert.match(found.stdout, new RegExp(`${id}  \\[friction: ${state}\\]`), found.stdout);
    }
  });
});

test("3.19 `list` refuses a flag it does not read, naming --where <field>=<value>, and lists nothing", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const decision = await library.recordDecision({ title: "Mailer", text: "Mailgun", status: "accepted" });
    const ran = await world.run(["library", "list", "decision", "--status", "accepted"]);
    assert.equal(ran.code, 2, ran.stderr);
    assert.match(ran.stderr, /--status/);
    assert.match(ran.stderr, /--where <field>=<value>/);
    assert.ok(!ran.stdout.includes(decision.id), ran.stdout);
  });
});

test("3.6 saving a memory is refused with its reason and writes nothing", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const { cursor } = await library.changesSince(0);
    const ran = await world.run(["library", "new", "memory", "--text", "Keep this", "--project", world.project]);
    assert.notEqual(ran.code, 0);
    assert.match(ran.stderr, /memor.*harness/i);
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("3.7 `related <artifact> --unlinked` lists the artifacts most like it that no link reaches", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const source = await library.defineTerm({ term: "Bounced confirmation", meaning: "Mailgun bounces the sign-up confirmation email from an unverified domain" });
    const linked = await library.defineTerm({ term: "Verified domain", meaning: "A mailgun domain whose confirmation email does not bounce", links: [source.id] });
    const unlinked = await library.defineTerm({ term: "Mailgun bounces", meaning: "Unverified domains bounce every confirmation email" });
    const stranger = await library.defineTerm({ term: "Planet", meaning: "The forest drawn as a globe" });

    const all = await world.run(["library", "related", source.id]);
    assert.equal(all.code, 0, all.stderr);
    for (const id of [linked.id, unlinked.id]) assert.ok(all.stdout.includes(id), all.stdout);
    assert.ok(!all.stdout.includes(stranger.id), all.stdout);
    assert.match(all.stdout, /linked via links → this/);

    const only = await world.run(["library", "related", source.id, "--unlinked"]);
    assert.equal(only.code, 0, only.stderr);
    assert.ok(only.stdout.includes(unlinked.id), only.stdout);
    assert.ok(!only.stdout.includes(linked.id), only.stdout);
    assert.match(only.stdout, /3 ranked, 1 already linked/);

    const missing = await world.run(["library", "related", "definition_000000000000"]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /no artifact/);
  });
});

test("3.8 `library retire` retires records with a reason and their writer", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Sign up" });
    const capability = await library.addCapability({ story: story.id, title: "Email" });
    const contract = await library.addContract({ capability: capability.id, title: "Sends mail" });
    const note = await library.defineTerm({ term: "Mailer", meaning: "Sends mail" });
    const { cursor } = await library.changesSince(0);
    const bare = await world.run(["library", "retire", contract.id, "--project", world.project]);
    assert.equal(bare.code, 2);
    assert.match(bare.stderr, /needs --reason/);
    assert.deepEqual((await library.changesSince(cursor)).changes, []);

    for (const record of [contract, note]) {
      const env = record === note ? { CODEX_THREAD_ID: "retire-record" } : undefined;
      const actor = record === note ? "session:retire-record" : `person:${userInfo().username}`;
      const ran = await world.run(["library", "retire", record.id, "--reason", "Covered elsewhere", "--project", world.project], env);
      assert.equal(ran.code, 0, ran.stderr);
      assert.ok(ran.stdout.includes(`Retired ${record.id}`), ran.stdout);
      assert.equal(await library.get(record.id), null);
      const retired = (await library.history({ id: record.id })).at(-1);
      assert.equal(retired?.action, "retired");
      assert.equal(retired?.reason, "Covered elsewhere");
      assert.equal(retired?.actor, actor);
    }
  });
});

test("3.9 `search` keeps the library's best-first order and scores, passing on the query and limit", async (t) => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const lesser = await library.defineTerm({ term: "Mailer 1", meaning: "Sends mail." });
    const best = await library.defineTerm({ term: "Mailer 2", meaning: "Needs a verified sender domain." });
    t.mock.method(library, "rankAll", async (query: string, options: { limit: number }) => {
      assert.equal(query, "verified sender");
      assert.deepEqual(options, { limit: 2 });
      return { by: "meaning", hits: [{ note: best, score: 0.987 }, { note: lesser, score: 0.123 }] };
    });

    const search = family(LIBRARY_FAMILIES[0]!).verbs.find((verb) => verb.name === "search")!;
    const caller = async () => ({ library, project: world.project, session: "person:test", folder: world.folder });
    const answer = await search.act(parseArgs(["verified", "sender", "--limit", "2"], [], world.folder), { cwd: world.folder, activityContext: caller } as unknown as Context);

    assert.equal(answer.text, `closest in meaning to "verified sender":\n  0.99  ${best.id}  [definition]  Mailer 2\n  0.12  ${lesser.id}  [definition]  Mailer 1`);
  });
});

test("3.9 `search` with no model gives at most --limit word matches and says why", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const mailers = new Map<string, string>();
    for (const n of [3, 2, 1]) {
      const note = await library.defineTerm({ term: `Mailer ${n}`, meaning: "The mailer needs a verified sender domain." });
      mailers.set(note.id, note.fields.term);
    }
    await library.defineTerm({ term: "Deploys", meaning: "Deploys go out on Tuesdays" });

    const ran = await world.run(["library", "search", "mailer", "--limit", "2"]);

    assert.equal(ran.code, 0, ran.stderr);
    assert.match(ran.stdout, /ranked by words: the embedding model is switched off/);
    const hits = [...ran.stdout.matchAll(/^  (definition_\w+)  \[definition\]  (.+)$/gm)];
    assert.equal(hits.length, 2, ran.stdout);
    assert.equal(new Set(hits.map((hit) => hit[1])).size, 2, ran.stdout);
    for (const hit of hits) assert.equal(mailers.get(hit[1]!), hit[2], ran.stdout);
    assert.doesNotMatch(ran.stdout, /Deploys|Tuesdays/);

    const story = await library.addStory({ title: "Sign up" });
    const capability = await library.addCapability({ story: story.id, title: "Email" });
    const contract = await library.addContract({ capability: capability.id, title: "Confirmation goes out by courier pigeon" });
    const found = await world.run(["library", "search", "courier", "pigeon"]);
    assert.equal(found.code, 0, found.stderr);
    assert.ok(found.stdout.includes(`${contract.id}  [contract]  1.1 · Confirmation goes out by courier pigeon`), found.stdout);
  });
});
