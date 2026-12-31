import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { contractHealth } from "@storytree/contract-health";
import { connect } from "@storytree/library";
import { LIBRARY_FAMILIES } from "@storytree/library/commands";
import { workRecords } from "@storytree/work-records";

import { parseArgs } from "./door/args.js";
import type { Context } from "./door/door.js";
import { family } from "./door/mount.js";
import { BuiltCommand, dropTestProjects, inWorld, testServerUrl, uniqueProjectName, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

function editHint(stdout: string): string | undefined {
  return /^Newest history entry: .*; to edit it, name it as read: (.*)$/m.exec(stdout)?.[1];
}

test("library 17.61 · phrase returns complete JSON records, selections and a continuation without trimming the phrase", async () => {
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

test("library 17.50 `read` returns the whole body", async () => {
  await inWorld(command, async (world) => {
    const run = async (args: string[]): Promise<Awaited<ReturnType<World["run"]>>> => {
      let ran = await world.run(args);
      for (let tries = 1; tries < 3 && /isn't reachable: its database took longer than/.test(ran.stderr); tries++) ran = await world.run(args);
      return ran;
    };
    const library = await world.library();
    const body = "First paragraph.\n\n" + "A long record keeps all of its words. ".repeat(80) + "\nLast paragraph.";
    const note = await library.defineTerm({ term: "Long record", meaning: body });
    const ran = await run(["library", "read", note.id]);
    assert.equal(ran.code, 0, ran.stderr);
    assert.ok(ran.stdout.includes(body), ran.stdout);
    assert.ok(ran.stdout.includes(note.id));
    const missing = await run(["library", "read", "definition_missing"]);
    assert.equal(missing.code, 1);
    assert.match(missing.stderr, /no record/);
  });
});

test("library 17.66 `library read <id> <id>…` prints every record named, whole, in one start; `--linked` adds each record their id lists name once; an id with no record refuses the read, naming each, and prints none", async () => {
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

test("library 17.72 · `library read <id> <id>… --bare` prints each record named exactly as without --bare, less its decision links, its Superseded by line and its Linked from block", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const old = await library.recordDecision({ title: "Mailgun", text: "Simple API", status: "accepted" });
    const replacement = await library.recordDecision({ title: "SES", text: "Lower cost", status: "accepted", supersedes: [old.id], justifications: { [old.id]: "SES replaces Mailgun." } });
    const term = await library.defineTerm({ term: "Mailer", meaning: "Sends mail", links: [old.id] });
    const ids = [old.id, replacement.id, term.id];
    const plain = await world.run(["library", "read", ...ids]);
    assert.equal(plain.code, 0, plain.stderr);
    const plainLines = plain.stdout.split("\n");
    for (const line of ["decision links:", "Linked from:"]) assert.ok(plainLines.includes(line), plain.stdout);
    assert.ok(plainLines.some((one) => one.startsWith("Superseded by")), plain.stdout);
    assert.ok(plainLines.some((one) => one.startsWith(`  ${term.id}  [definition]`)), plain.stdout);
    const bare = await world.run(["library", "read", ...ids, "--bare"]);
    assert.equal(bare.code, 0, bare.stderr);
    const dropped = (line: string, index: number, lines: string[]): boolean => {
      if (line === "decision links:" || line === "Linked from:" || line.startsWith("Superseded by")) return true;
      const before = lines.slice(0, index).reverse().find((one) => !one.startsWith("  "));
      return line.startsWith("  ") && (before === "decision links:" || before === "Linked from:");
    };
    const expected = plainLines.filter((line, index, lines) => !dropped(line, index, lines));
    assert.deepEqual(bare.stdout.split("\n"), expected, bare.stdout);
    for (const text of ["text: Lower cost", "meaning: Sends mail", "text: Simple API"]) assert.ok(bare.stdout.includes(text), bare.stdout);
  });
});

test("library 17.59 `read --field` prints one field exactly as stored, and refuses a field the record does not have", async () => {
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

test("library 17.70 `read --field --out` writes the one field to the file exactly as stored, whatever stdout carries, and --out alone is refused", async () => {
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

test("library 17.73 · `library read <id>`, with or without --bare, names the record's newest history entry seq as `--project <the project it was read from> --read <seq>`, and an edit by another writer naming that seq succeeds", async () => {
  await inWorld(command, async (world) => {
    const productName = uniqueProjectName();
    const server = await connect({ url: testServerUrl() });
    try {
      const own = await world.library();
      await own.markFactory();
      const product = await server.openProject(productName);
      await product.recordFactory(world.project);
      for (const [project, library, from] of [[productName, product, ["--project", productName]], [world.project, own, []]] as const) {
        const note = await library.defineTerm({ term: "Seq", meaning: "First" });
        await library.editNote(note.id, { meaning: "Second" }, { actor: "person:Sam" });
        await library.editNote(note.id, { meaning: "Third" }, { actor: "person:Sam" });
        const newest = (await library.history({ id: note.id })).at(-1)!.seq;
        assert.ok(newest > 1, String(newest));
        const hint = `library edit ${note.id} … --project ${project} --read ${newest}`;
        for (const extra of [[], ["--bare"]]) {
          const read = await world.run(["library", "read", note.id, ...from, ...extra]);
          assert.equal(read.code, 0, read.stderr);
          assert.equal(read.stdout.match(/--read (\d+)/)?.[1], String(newest), read.stdout);
          assert.equal(editHint(read.stdout), hint, read.stdout);
        }
        const edit = await world.run(hint.split(" ").flatMap((word) => (word === "…" ? ["--meaning", "Mine"] : [word])));
        assert.equal(edit.code, 0, edit.stderr);
        assert.equal(((await library.get(note.id))?.fields as { meaning?: string } | undefined)?.meaning, "Mine");
      }
    } finally {
      await server.close();
      await dropTestProjects([productName]);
    }
  });
});

test("library 17.73 · `library read <id> --field <f> --out <file>` prints `--project <the project it was read from> --read <seq>` for the record's newest history entry seq and still writes the field to the file byte for byte", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const meaning = "  Indented first line.\n\nA trailing blank line and spaces follow.  \n\n";
    const note = await library.defineTerm({ term: "Raw", meaning });
    await library.editNote(note.id, { meaning }, { actor: "person:Sam" });
    const newest = (await library.history({ id: note.id })).at(-1)!.seq;
    assert.ok(newest > 1, String(newest));
    const saved = await world.run(["library", "read", note.id, "--field", "meaning", "--out", "meaning.txt"]);
    assert.equal(saved.code, 0, saved.stderr);
    assert.equal(saved.stdout.match(/--read (\d+)/)?.[1], String(newest), saved.stdout);
    assert.equal(editHint(saved.stdout), `library edit ${note.id} … --project ${world.project} --read ${newest}`, saved.stdout);
    assert.equal(readFileSync(path.join(world.folder, "meaning.txt"), "utf8"), meaning);
  });
});

test("library 6.37 · `library read --field` captured from the real command line and written back with `library edit --<field> @file` leaves a field ending in one newline, and one ending in two, byte for byte as stored", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const values = ["The owner’s call: it isn’t ‘settled’ yet.\n\n  Indented line.\n", "The owner’s call: it isn’t ‘settled’ yet.\n\n  Indented line.\n\n"];
    for (const [index, meaning] of values.entries()) {
      const note = await library.defineTerm({ term: `Raw ${index}`, meaning });
      const read = await world.run(["library", "read", note.id, "--field", "meaning"]);
      assert.equal(read.code, 0, read.stderr);
      assert.equal(read.stdout, meaning);
      writeFileSync(path.join(world.folder, "meaning.txt"), read.stdout);
      const written = await world.run(["library", "edit", note.id, "--meaning", "@meaning.txt", "--project", world.project]);
      assert.equal(written.code, 0, written.stderr);
      assert.equal(((await library.get(note.id))?.fields as { meaning?: string } | undefined)?.meaning, meaning);
      const again = await world.run(["library", "read", note.id, "--field", "meaning"]);
      assert.equal(again.code, 0, again.stderr);
      assert.equal(again.stdout, meaning);
    }
  });
});

test("library 17.51 `edit` changes only the named fields", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Sign up", description: "Visitors join" });
    const capability = await library.addCapability({ story: story.id, title: "Email" });
    const contract = await library.addContract({ capability: capability.id, title: "Sends mail" });
    const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Form", objective: "Build it", body: "Email form" });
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

test("library 17.52 `new` without a required field is refused, naming it", async () => {
  await inWorld(command, async (world) => {
    const ran = await world.run(["library", "new", "story", "--description", "Visitors can sign up", "--project", world.project]);

    assert.equal(ran.code, 1);
    assert.match(ran.stderr, /\btitle\b/);
    assert.deepEqual((await (await world.library()).changesSince(0)).changes, []);
  });
});

test("library 17.53 `history` lists every write with its writer, including retirement", async () => {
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

test("library 17.53 `history --fields` shows a contract's reported red then green after both writes", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "First build" });
    const capability = await library.addCapability({ story: story.id, title: "Build" });
    const contract = await library.addContract({ capability: capability.id, title: "It works" });
    await contractHealth(library).reportHealth(contract.id, "failing", { by: "session:builder", note: "Test went red" });
    await contractHealth(library).reportHealth(contract.id, "passing", { by: "session:builder", note: "Test went green" });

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

test("library 17.54 `list` shows only live records of the kind and filters by a field", async () => {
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

test("library 17.68 `list friction` leaves out resolved and dismissed reports unless --all, saying how many, and `search` says each report's state", async () => {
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

test("library 17.67 `list` refuses a flag it does not read, naming --where <field>=<value>, and lists nothing", async () => {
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

test("library 17.55 saving a memory is refused with its reason and writes nothing", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const { cursor } = await library.changesSince(0);
    const ran = await world.run(["library", "new", "memory", "--text", "Keep this", "--project", world.project]);
    assert.notEqual(ran.code, 0);
    assert.match(ran.stderr, /memor.*harness/i);
    assert.deepEqual((await library.changesSince(cursor)).changes, []);
  });
});

test("library 17.56 `related <artifact> --unlinked` lists the artifacts most like it that no link reaches", async () => {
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

test("library 17.57 `library retire` retires records with a reason and their writer", async () => {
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
const WORDS_HEADING = (words: string, under = "") => new RegExp(`^ranked by words: the embedding model is switched off.*; the records holding every word of "${words}"${under}:$`);

function treeOf(stdout: string): string[] {
  return stdout.split("\n\nnext:")[0]!.split("\n");
}

async function courierLibrary(library: Awaited<ReturnType<World["library"]>>) {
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

test("library 17.58 `search` draws the tree for a person: stories and the unplaced branch ordered by their best record, branches within a story likewise, each record with its hit count and each branch with its shown, hits and other records holding two of the words", async (t) => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const billing = await library.addStory({ title: "Billing" });
    const invoices = await library.addCapability({ story: billing.id, title: "Invoices" });
    const signUp = await library.addStory({ title: "Sign up" });
    const email = await library.addCapability({ story: signUp.id, title: "Email" });
    const password = await library.addCapability({ story: signUp.id, title: "Password" });
    const invoice = await library.addContract({ capability: invoices.id, title: "Invoice goes from a verified sender", description: "Never anonymous" });
    const domain = await library.recordDecision({ status: "accepted", title: "Sender domain is verified", text: "A verified sender domain, verified once.", frontCoverOf: email.id });
    const sender = await library.defineTerm({ term: "Sender", meaning: "The verified sender of a mail." });
    const mailVerified = await library.recordDecision({ status: "accepted", title: "Mail is verified", text: "Nothing else.", frontCoverOf: signUp.id });
    const before = await library.addContract({ capability: email.id, title: "Sender is verified before sending", description: "Always" });
    const reset = await library.addContract({ capability: password.id, title: "Reset mail comes from a verified sender", description: "Always" });
    const relay = await library.defineTerm({ term: "Relay", meaning: "A verified hop." });
    const ranking = [invoice, domain, sender, mailVerified, before, reset, relay];
    t.mock.method(library, "rankAll", async (query: string) => {
      assert.equal(query, "verified sender");
      return { by: "meaning", hits: ranking.map((note, at) => ({ note, score: 0.9 - at * 0.1 })) };
    });

    const search = family(LIBRARY_FAMILIES[0]!).verbs.find((verb) => verb.name === "search")!;
    const caller = async () => ({ library, project: world.project, session: "person:test", folder: world.folder });
    const answer = await search.act(parseArgs(["verified", "sender", "--limit", "5"], [], world.folder), { cwd: world.folder, activityContext: caller } as unknown as Context);

    assert.equal(answer.text, [
      `closest in meaning to "verified sender":`,
      `${billing.fields.title}  ${billing.id}  (1 shown, 2 hits, +0 more)`,
      `  ${invoices.fields.title}  ${invoices.id}  (1 shown, 2 hits, +0 more)`,
      `      0.90  ${invoice.id}  [contract]  ${invoice.fields.title}  hits 2`,
      `${signUp.fields.title}  ${signUp.id}  (3 shown, 8 hits, +1 more)`,
      `  ${email.fields.title}  ${email.id}  (2 shown, 7 hits, +0 more)`,
      `      0.80  ${domain.id}  [decision]  Sender domain is verified  hits 5`,
      `      0.50  ${before.id}  [contract]  ${before.fields.title}  hits 2`,
      `  on the story itself  (1 shown, 1 hits, +0 more)`,
      `      0.60  ${mailVerified.id}  [decision]  Mail is verified  hits 1`,
      `on no story or capability  (1 shown, 3 hits, +0 more)`,
      `      0.70  ${sender.id}  [definition]  Sender  hits 3`,
    ].join("\n"));
  });
});

test("library 17.58 `search` run from an agent's shell gives the line-free form: one heading per branch naming its story and capability in full with their ids and counts, then its records flush left with their hit counts, no indentation and no explanation line", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const { dovecote, story, email, confirmation } = await courierLibrary(library);

    const ran = await world.run(["library", "search", "courier", "pigeon", "--limit", "4"], { CODEX_THREAD_ID: "agent-shell" });

    assert.equal(ran.code, 0, ran.stderr);
    const [heading, ...lines] = treeOf(ran.stdout);
    assert.match(heading!, WORDS_HEADING("courier pigeon"));
    assert.deepEqual(lines, [
      `on no story or capability (1 shown, 2 hits, +0 more)`,
      `${dovecote.id}  [definition]  Dovecote  hits 2`,
      `${story.fields.title} ${story.id}, on the story itself (story: 3 shown, 6 hits, +2 more; on the story itself: 1 shown, 2 hits, +0 more)`,
      `${story.id}  [story]  ${story.fields.title}  hits 2`,
      `${story.fields.title} ${story.id} > ${email.fields.title} ${email.id} (story: 3 shown, 6 hits, +2 more; capability: 2 shown, 4 hits, +1 more)`,
      `${email.id}  [capability]  ${email.fields.title}  hits 2`,
      `${confirmation.id}  [contract]  ${confirmation.fields.title}  hits 2`,
    ]);
  });
});

test("library 17.58 `search --under <id>` keeps only that capability's records, or all of a story's branches, applying the limit and the counts within the scope, and refuses an id that is neither a story nor a capability", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const { dovecote, story, email, confirmation, unreliable, relay, reset, resetRelay } = await courierLibrary(library);
    const agent = { CODEX_THREAD_ID: "agent-shell" };
    const storyName = `${story.fields.title} ${story.id}`;

    const narrow = await world.run(["library", "search", "courier", "pigeon", "--under", email.id, "--limit", "2"], agent);
    assert.equal(narrow.code, 0, narrow.stderr);
    const [narrowHeading, ...narrowLines] = treeOf(narrow.stdout);
    assert.match(narrowHeading!, WORDS_HEADING("courier pigeon", ` under ${email.id}`));
    assert.deepEqual(narrowLines, [
      `${storyName} > ${email.fields.title} ${email.id} (story: 2 shown, 4 hits, +1 more; capability: 2 shown, 4 hits, +1 more)`,
      `${email.id}  [capability]  ${email.fields.title}  hits 2`,
      `${confirmation.id}  [contract]  ${confirmation.fields.title}  hits 2`,
    ]);

    const wide = await world.run(["library", "search", "courier", "pigeon", "--under", story.id], agent);
    assert.equal(wide.code, 0, wide.stderr);
    const [wideHeading, ...wideLines] = treeOf(wide.stdout);
    assert.match(wideHeading!, WORDS_HEADING("courier pigeon", ` under ${story.id}`));
    assert.deepEqual(wideLines, [
      `${storyName}, on the story itself (story: 6 shown, 11 hits, +0 more; on the story itself: 1 shown, 2 hits, +0 more)`,
      `${story.id}  [story]  ${story.fields.title}  hits 2`,
      `${storyName} > ${email.fields.title} ${email.id} (story: 6 shown, 11 hits, +0 more; capability: 4 shown, 7 hits, +0 more)`,
      `${email.id}  [capability]  ${email.fields.title}  hits 2`,
      `${confirmation.id}  [contract]  ${confirmation.fields.title}  hits 2`,
      `${unreliable.id}  [contract]  ${unreliable.fields.title}  hits 1`,
      `${relay.id}  [contract]  ${relay.fields.title}  hits 2`,
      `${storyName} > ${reset.fields.title} ${reset.id} (story: 6 shown, 11 hits, +0 more; capability: 1 shown, 2 hits, +0 more)`,
      `${resetRelay.id}  [contract]  ${resetRelay.fields.title}  hits 2`,
    ]);

    for (const neither of [dovecote.id, confirmation.id, "capability_000000000000"]) {
      const refused = await world.run(["library", "search", "courier", "pigeon", "--under", neither], agent);
      assert.equal(refused.code, 2, refused.stdout);
      assert.equal(refused.stdout, "");
      assert.ok(refused.stderr.includes(`under takes a story or capability id; ${neither} is neither`), refused.stderr);
    }
  });
});

test("library 17.58 `search` prints a story's and a capability's whole title, over a hundred characters, in the drawn tree and in the line-free form", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const storyTitle = `${"Visitor signs up from a shared link ".repeat(4)}and lands`;
    const capabilityTitle = `${"Confirmation mail reaches the inbox ".repeat(4)}in time`;
    assert.ok(storyTitle.length > 100 && capabilityTitle.length > 100);
    const story = await library.addStory({ title: storyTitle });
    const capability = await library.addCapability({ story: story.id, title: capabilityTitle });
    const contract = await library.addContract({ capability: capability.id, title: "Courier delivers it", description: "By hand" });

    const person = await world.run(["library", "search", "courier"]);
    assert.equal(person.code, 0, person.stderr);
    assert.deepEqual(treeOf(person.stdout).slice(1), [
      `${storyTitle}  ${story.id}  (1 shown, 1 hits, +0 more)`,
      `  ${capability.fields.title}  ${capability.id}  (1 shown, 1 hits, +0 more)`,
      `      ${contract.id}  [contract]  ${contract.fields.title}  hits 1`,
    ]);

    const agent = await world.run(["library", "search", "courier"], { CODEX_THREAD_ID: "agent-shell" });
    assert.equal(agent.code, 0, agent.stderr);
    assert.deepEqual(treeOf(agent.stdout).slice(1), [
      `${storyTitle} ${story.id} > ${capability.fields.title} ${capability.id} (story: 1 shown, 1 hits, +0 more; capability: 1 shown, 1 hits, +0 more)`,
      `${contract.id}  [contract]  ${contract.fields.title}  hits 1`,
    ]);
  });
});

test("library 17.58 `search` with no model gives at most --limit word matches, grouped, and says why", async () => {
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
    const [heading, branch, ...records] = treeOf(ran.stdout);
    assert.match(heading!, WORDS_HEADING("mailer"));
    assert.equal(branch, "on no story or capability  (2 shown, 4 hits, +1 more)");
    assert.equal(records.length, 2, ran.stdout);
    const hits = records.map((line) => line.match(/^      (definition_\w+)  \[definition\]  (.+)  hits 2$/));
    assert.ok(hits.every((hit) => hit !== null), ran.stdout);
    assert.equal(new Set(hits.map((hit) => hit![1])).size, 2, ran.stdout);
    for (const hit of hits) assert.equal(mailers.get(hit![1]!), hit![2], ran.stdout);
    assert.doesNotMatch(ran.stdout, /Deploys|Tuesdays/);

    const story = await library.addStory({ title: "Sign up" });
    const capability = await library.addCapability({ story: story.id, title: "Email" });
    const contract = await library.addContract({ capability: capability.id, title: "Confirmation goes out by courier pigeon" });
    const found = await world.run(["library", "search", "courier", "pigeon"]);
    assert.equal(found.code, 0, found.stderr);
    assert.ok(found.stdout.includes(`      ${contract.id}  [contract]  1.1 · Confirmation goes out by courier pigeon  hits 2`), found.stdout);
  });
});
