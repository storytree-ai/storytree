import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { LIBRARY_FAMILIES } from "@storytree/library/commands";

import { parseArgs } from "./door/args.js";
import type { Context } from "./door/door.js";
import { family } from "./door/mount.js";
import { BuiltCommand, inWorld, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

function treeOf(stdout: string): string[] {
  return stdout.split("\n\nnext:")[0]!.split("\n");
}

async function retireUnderCovers(library: Awaited<ReturnType<World["library"]>>, parked: string, ...parts: string[]) {
  const held = (await library.list("decision")).filter((decision) => decision.fields.frontCoverOf?.some((shelf) => parts.includes(shelf)));
  const recorded = new Map<string, number>();
  for (const decision of held) {
    recorded.set(decision.id, (await library.history({ id: decision.id })).at(-1)!.seq);
    await library.editNote(decision.id, { frontCoverOf: parked }, { read: { frontCoverOf: decision.fields.frontCoverOf } });
  }
  for (const part of parts) await library.retire(part, "wrongly recorded");
  for (const [id, seq] of recorded) await library.revert(id, seq, (await library.history({ id })).at(-1)!.seq);
}

async function manyShelves(library: Awaited<ReturnType<World["library"]>>) {
  const billing = await library.addStory({ title: "Billing" });
  const invoices = await library.addCapability({ story: billing.id, title: "Invoices" });
  const signUp = await library.addStory({ title: "Sign up" });
  const email = await library.addCapability({ story: signUp.id, title: "Email" });
  const password = await library.addCapability({ story: signUp.id, title: "Password" });
  const sms = await library.addCapability({ story: signUp.id, title: "Text message" });
  const file = (title: string, ...shelves: string[]) => library.recordDecision({ status: "accepted", title, text: "Decide it.", frontCoverOf: shelves });
  return { billing, invoices, signUp, email, password, sms, file };
}

test("library 6.65 · `search --under`, given a story or capability, returns a decision when any shelf in its frontCoverOf is that part or one of that story's capabilities, listed once under the first live shelf inside the scope, the ranking's order, limit and counts unchanged", async (t) => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const { billing, invoices, signUp, email, password, sms, file } = await manyShelves(library);
    const second = await file("Courier pigeon second", invoices.id, email.id);
    const elsewhere = await file("Courier pigeon elsewhere", invoices.id);
    const several = await file("Courier pigeon several", invoices.id, sms.id, password.id, email.id, signUp.id);
    const storyShelf = await file("Courier pigeon story shelf", invoices.id, signUp.id);
    const home = await file("Courier pigeon home", email.id);
    const moved = await file("Courier pigeon moved off sign up", sms.id, invoices.id);
    await retireUnderCovers(library, email.id, sms.id);
    const ranking = [second, elsewhere, several, storyShelf, home, moved];
    t.mock.method(library, "rankAll", async () => ({ by: "meaning", hits: ranking.map((note, at) => ({ note, score: 0.9 - at * 0.1 })) }));

    const search = family(LIBRARY_FAMILIES[0]!).verbs.find((verb) => verb.name === "search")!;
    const caller = async () => ({ library, project: world.project, session: "person:test", folder: world.folder });
    const under = async (id: string, ...more: string[]): Promise<string[]> => {
      const answer = await search.act(parseArgs(["courier", "pigeon", "--under", id, ...more], [], world.folder), { cwd: world.folder, activityContext: caller } as unknown as Context);
      return answer.text!.split("\n").map((line) => line.replace(/  also on .*$/, ""));
    };
    const heading = (id: string) => `closest in meaning to "courier pigeon" under ${id}:`;
    const branch = (part: { id: string; fields: { title: string } }, counts: string) => `  ${part.fields.title}  ${part.id}  (${counts})`;
    const story = (part: { id: string; fields: { title: string } }, counts: string) => `${part.fields.title}  ${part.id}  (${counts})`;
    const record = (score: string, decision: { id: string; fields: { title: string } }) => `      ${score}  ${decision.id}  [decision]  ${decision.fields.title}  hits 2`;

    assert.deepEqual(await under(signUp.id), [
      heading(signUp.id),
      story(signUp, "4 shown, 8 hits, +0 more"),
      branch(email, "2 shown, 4 hits, +0 more"),
      record("0.90", second),
      record("0.50", home),
      branch(password, "1 shown, 2 hits, +0 more"),
      record("0.70", several),
      `  on the story itself  (1 shown, 2 hits, +0 more)`,
      record("0.60", storyShelf),
    ]);
    assert.deepEqual(await under(signUp.id, "--limit", "2"), [
      heading(signUp.id),
      story(signUp, "2 shown, 4 hits, +2 more"),
      branch(email, "1 shown, 2 hits, +1 more"),
      record("0.90", second),
      branch(password, "1 shown, 2 hits, +0 more"),
      record("0.70", several),
    ]);
    assert.deepEqual(await under(email.id), [
      heading(email.id),
      story(signUp, "3 shown, 6 hits, +0 more"),
      branch(email, "3 shown, 6 hits, +0 more"),
      record("0.90", second),
      record("0.70", several),
      record("0.50", home),
    ]);
    assert.deepEqual(await under(password.id), [
      heading(password.id),
      story(signUp, "1 shown, 2 hits, +0 more"),
      branch(password, "1 shown, 2 hits, +0 more"),
      record("0.70", several),
    ]);
    for (const scope of [invoices.id, billing.id]) {
      assert.deepEqual(await under(scope), [
        heading(scope),
        story(billing, "5 shown, 10 hits, +0 more"),
        branch(invoices, "5 shown, 10 hits, +0 more"),
        record("0.90", second),
        record("0.80", elsewhere),
        record("0.70", several),
        record("0.60", storyShelf),
        record("0.40", moved),
      ]);
    }
  });
});

test("library 6.66 · `search` lists a decision on several live shelves once and ends its line with every other live shelf, in the drawn tree and the line-free form, grouped under its first live shelf with no --under, never naming a retired shelf, and saying nothing of a record with no other live shelf", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const { billing, invoices, signUp, email, password, sms, file } = await manyShelves(library);
    const several = await file("Courier several", invoices.id, email.id, signUp.id);
    const storyFirst = await file("Courier story first", signUp.id, password.id);
    const retiredFirst = await file("Courier retired first", sms.id, password.id, invoices.id);
    const retiredOther = await file("Courier retired other", email.id, sms.id);
    const single = await file("Courier single", email.id);
    const definition = await library.defineTerm({ term: "Courier", meaning: "A bird." });
    await retireUnderCovers(library, email.id, sms.id);

    type Part = { id: string; fields: { title: string } };
    const record = (decision: Part, ...also: Part[]) =>
      `${decision.id}  [decision]  ${decision.fields.title}  hits 1${also.length === 0 ? "" : `  also on ${also.map((part) => `${part.fields.title} ${part.id}`).join(", ")}`}`;
    const agent = { CODEX_THREAD_ID: "agent-shell" };
    const search = async (args: string[], env?: Record<string, string>): Promise<string[]> => {
      const ran = await world.run(["library", "search", "courier", ...args], env);
      assert.equal(ran.code, 0, ran.stderr);
      assert.ok(!ran.stdout.includes(sms.id) && !ran.stdout.includes(sms.fields.title), ran.stdout);
      return treeOf(ran.stdout);
    };
    const linesOf = (lines: readonly string[], id: string) => lines.filter((line) => line.trimStart().startsWith(`${id}  [`));
    const above = (lines: readonly string[], id: string) => {
      const at = lines.findIndex((line) => line.startsWith(`${id}  [`));
      assert.ok(at > 0, lines.join("\n"));
      return lines.slice(0, at).reverse().find((line) => !/^[a-z]+_[0-9a-f]+  \[/.test(line))!;
    };
    const expected = [
      { decision: several, also: [email, signUp], heading: `${billing.fields.title} ${billing.id} > ${invoices.fields.title} ${invoices.id} (` },
      { decision: storyFirst, also: [password], heading: `${signUp.fields.title} ${signUp.id}, on the story itself (` },
      { decision: retiredFirst, also: [invoices], heading: `${signUp.fields.title} ${signUp.id} > ${password.fields.title} ${password.id} (` },
      { decision: retiredOther, also: [], heading: `${signUp.fields.title} ${signUp.id} > ${email.fields.title} ${email.id} (` },
      { decision: single, also: [], heading: `${signUp.fields.title} ${signUp.id} > ${email.fields.title} ${email.id} (` },
    ];

    const free = await search(["--limit", "20"], agent);
    const drawn = await search(["--limit", "20"]);
    for (const { decision, also, heading } of expected) {
      assert.deepEqual(linesOf(free, decision.id), [record(decision, ...also)], free.join("\n"));
      assert.deepEqual(linesOf(drawn, decision.id), [`      ${record(decision, ...also)}`], drawn.join("\n"));
      assert.ok(above(free, decision.id).startsWith(heading), `${decision.fields.title} is under its first live shelf:\n${free.join("\n")}`);
    }
    assert.deepEqual(linesOf(free, definition.id), [`${definition.id}  [definition]  Courier  hits 1`], free.join("\n"));

    const scoped = await search(["--under", email.id], agent);
    assert.deepEqual(linesOf(scoped, several.id), [record(several, invoices, signUp)], `under its second shelf it names the others:\n${scoped.join("\n")}`);
  });
});
