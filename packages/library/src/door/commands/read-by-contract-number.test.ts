import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { connect, type Library } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "./verbs.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function numberedWorld(t: TestContext) {
  const storytree = await connect({ url: testServerUrl() });
  const [project, productName] = [uniqueProjectName(), uniqueProjectName()];
  const folder = mkdtempSync(path.join(tmpdir(), "read-number-"));
  t.after(async () => {
    try {
      await storytree.dropProject(productName);
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
      await removeTemp(folder);
    }
  });
  const library = await storytree.openProject(project);
  await library.markFactory();
  const product = await storytree.openProject(productName);
  await product.recordFactory(project);
  const family = LIBRARY_FAMILIES.find((one) => one.name === "library")!;
  const verb = family.verbs.find((one) => mounted(one.command) && one.command.name === "read")! as Verb<VerbInputs, LibraryVerbContext>;
  const context: LibraryVerbContext = { library, project, session: "curator", folder, writer: { actor: "session:curator" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const read = (ids: string[], options: { field?: string; out?: string; bare?: boolean; linked?: boolean; project?: string } = {}) =>
    verb.act({ ids, linked: false, bare: false, field: undefined, out: undefined, project: undefined, ...options } as never, context, WORDS);
  const part = async (storyTitle: string, capabilityTitle: string, within: Library = library) => {
    const story = await within.addStory({ title: storyTitle });
    const capability = await within.addCapability({ title: capabilityTitle, story: story.id });
    return { story, capability };
  };
  return { library, product, productName, project, folder, read, part };
}

test("17.98 · `library read <contract number>`, the number one live contract's title carries, answers as reading that contract by its id does, with --field too", async (t) => {
  const { library, product, productName, folder, read, part } = await numberedWorld(t);
  const sending = await part("Parcel sending", "Label form");
  const near = await library.addContract({ title: "17.9 · The label carries the sender's street and town", capability: sending.capability.id });
  const target = await library.addContract({ title: "17.98 · The label carries the recipient's postcode in capitals", capability: sending.capability.id });
  await library.addContract({ title: "17.99 · The label repeats what 17.98 prints, on the customs slip too", capability: sending.capability.id });
  const tracking = await part("Parcel tracking", "Depot scan");
  await library.addContract({ title: "117.98 · A scan records the depot it was made at", capability: tracking.capability.id });
  const overtaken = await library.addContract({ title: "17.98 · A scan records the van it was made from", capability: tracking.capability.id });
  await library.retire(overtaken.id, "Vans are not tracked");
  const billing = await part("Parcel billing", "Weight band");
  const invoice = await library.addCapability({ title: "Invoice line", story: billing.story.id });
  const link = await library.addEdge({ from: invoice.id, to: billing.capability.id });
  const onLink = await library.addContract({ title: "3.7 · The invoice takes its weight band from the scales", edge: link.id });
  const elsewhere = await part("Parcel quoting", "Price form", product);
  const there = await product.addContract({ title: "8.1 · The quote names its currency", capability: elsewhere.capability.id });

  const byId = await read([target.id]);
  assert.match(byId.text, new RegExp(`^${target.id}  \\[contract\\]`), byId.text);
  assert.deepEqual(await read(["17.98"]), byId, "read whole, as by its id; a near number, a retired contract and a title that only mentions it do not count");
  for (const options of [{ bare: true }, { linked: true }]) {
    assert.deepEqual(await read(["17.98"], options), await read([target.id], options), JSON.stringify(options));
  }
  assert.deepEqual(await read(["17.9"]), await read([near.id]), "17.9 is its own number");
  assert.deepEqual(await read(["3.7"]), await read([onLink.id]), "a contract on a link");

  const titled = await read(["17.98"], { field: "title" });
  assert.equal(titled.text, "17.98 · The label carries the recipient's postcode in capitals");
  assert.deepEqual(titled, await read([target.id], { field: "title" }));
  const file = path.join(folder, "title.txt");
  const writtenById = await read([target.id], { field: "title", out: "title.txt" });
  rmSync(file);
  assert.deepEqual(await read(["17.98"], { field: "title", out: "title.txt" }), writtenById);
  assert.equal(readFileSync(file, "utf8"), "17.98 · The label carries the recipient's postcode in capitals");

  assert.deepEqual(await read(["17.98", "3.7"]), await read([target.id, onLink.id]), "several numbers, in the order given");
  assert.deepEqual(await read(["17.98", target.id]), byId, "a number and its contract's id are one record");

  const inProduct = await read([there.id], { project: productName });
  assert.ok(inProduct.text.includes("title: 8.1 · The quote names its currency"), inProduct.text);
  assert.deepEqual(await read(["8.1"], { project: productName }), inProduct, "--project looks the number up in that project");
});

test("17.99 · `library read <contract number>` of a number several live contracts' titles carry lists each one's id, title and story and prints no record whole; with --field it is refused with that list and writes no file", async (t) => {
  const { library, folder, read, part } = await numberedWorld(t);
  const proof = (reason: string) => ({ by: "test-criterion" as const, reason });
  const sending = await part("Parcel sending", "Label form");
  const printed = await library.addContract({ title: "3.2 · The label prints the sender's name and street before the parcel leaves the counter", capability: sending.capability.id, proof: proof("Only a whole record shows the label") });
  await library.addContract({ title: "3.20 · The label prints a barcode under the address", capability: sending.capability.id });
  const tracking = await part("Parcel tracking", "Depot scan");
  const page = await library.addCapability({ title: "Status page", story: tracking.story.id });
  const link = await library.addEdge({ from: page.id, to: tracking.capability.id });
  const scanned = await library.addContract({ title: "3.2 · A scan at the depot reaches the page the recipient was sent", edge: link.id, proof: proof("Only a whole record shows the scan") });
  const billing = await part("Parcel billing", "Weight band");
  const billed = await library.addContract({ title: "3.2 · The invoice lists each weight in grams", capability: billing.capability.id, proof: proof("Only a whole record shows the invoice") });
  const returns = await part("Parcel returns", "Return slip");
  const overtaken = await library.addContract({ title: "3.2 · The return slip is printed with the label", capability: returns.capability.id });
  await library.retire(overtaken.id, "Slips are printed on request");
  const term = await library.defineTerm({ term: "Parcel", meaning: "Only a whole record shows what is sent." });
  const stories = [sending.story, tracking.story, billing.story, returns.story];
  const whole = /schema \d|^Created:|^Newest history entry:|Only a whole record/m;

  const listed = (await read(["3.2"])).text;
  assert.deepEqual([...new Set(listed.match(/contract_[0-9a-f]+/g))].sort(), [printed.id, scanned.id, billed.id].sort(), listed);
  const entries = [[printed, sending.story], [scanned, tracking.story], [billed, billing.story]].map(([contract, story]) => {
    const found = listed.split("\n").filter((line) => line.includes(contract!.id));
    assert.equal(found.length, 1, listed);
    const line = found[0]!;
    assert.ok(line.includes((contract!.fields as { title: string }).title), `${contract!.id}'s title: ${listed}`);
    const named = stories.filter((one) => line.includes(one.id) || line.includes((one.fields as { title: string }).title));
    assert.deepEqual(named.map((one) => one.id), [story!.id], `${contract!.id}'s story: ${listed}`);
    return line;
  });
  assert.doesNotMatch(listed, whole);

  const beside = (await read(["3.2", term.id])).text;
  for (const line of entries) assert.ok(beside.includes(line), beside);
  assert.doesNotMatch(beside, whole, "beside another id, still only the list");

  for (const options of [{ field: "title" }, { field: "title", out: "title.txt" }]) {
    const refusal: unknown = await read(["3.2"], options).then(
      (answer) => assert.fail(`answered: ${answer.text}`),
      (error: unknown) => error,
    );
    assert.ok(refusal instanceof VerbRefusal, String(refusal));
    for (const line of entries) assert.ok(refusal.message.includes(line), refusal.message);
    assert.doesNotMatch(refusal.message, whole);
  }
  assert.equal(existsSync(path.join(folder, "title.txt")), false, "no file is written");
});

async function threeShareANumber(t: TestContext) {
  const world = await numberedWorld(t);
  const { library, part } = world;
  const sending = await part("Parcel sending", "Label form");
  const printed = await library.addContract({ title: "3.2 · The label prints the sender's name and street", capability: sending.capability.id });
  const tracking = await part("Parcel tracking", "Depot scan");
  const page = await library.addCapability({ title: "Status page", story: tracking.story.id });
  const link = await library.addEdge({ from: page.id, to: tracking.capability.id });
  const scanned = await library.addContract({ title: "3.2 · A scan at the depot reaches the recipient's page", edge: link.id });
  const billing = await part("Parcel billing", "Weight band");
  const billed = await library.addContract({ title: "3.2 · The invoice lists each weight in grams", capability: billing.capability.id });
  return { ...world, sending, printed, link, scanned, billing, billed, stories: [sending.story, tracking.story, billing.story] };
}

async function assertListedWithoutAStory(
  world: Awaited<ReturnType<typeof threeShareANumber>>,
  orphan: { id: string; fields: unknown },
  retired: string,
) {
  const { library, read, folder, stories } = world;
  const before = (await read(["3.2"])).text.split("\n");
  await library.retire(retired, "The work moved elsewhere");

  const listed = (await read(["3.2"])).text;
  const lines = listed.split("\n");
  const others = (all: string[]) => all.filter((line) => !line.includes(orphan.id));
  assert.deepEqual(others(lines), others(before), "the other contracts' lines are unchanged");
  assert.equal(lines.length, before.length, listed);
  const found = lines.filter((line) => line.includes(orphan.id));
  assert.equal(found.length, 1, listed);
  const line = found[0]!;
  assert.ok(line.includes((orphan.fields as { title: string }).title), `its title: ${listed}`);
  assert.match(line, /\bno (live )?story\b/i, listed);
  assert.ok(line.includes(retired), `names ${retired}: ${listed}`);
  const live = stories.filter((one) => one.id !== retired);
  assert.deepEqual(live.filter((one) => line.includes(one.id) || line.includes((one.fields as { title: string }).title)), [], `no live story named for it: ${listed}`);

  await assert.rejects(read(["3.2"], { field: "title", out: "title.txt" }), (error: unknown) => {
    assert.ok(error instanceof VerbRefusal, String(error));
    assert.ok(error.message.includes(line), error.message);
    return true;
  });
  assert.equal(existsSync(path.join(folder, "title.txt")), false, "no file is written");
}

test("17.99 · `library read <contract number>` of a shared number still lists a contract whose capability has been retired, saying it has no live story and naming the capability, the others' lines unchanged", async (t) => {
  const world = await threeShareANumber(t);
  await assertListedWithoutAStory(world, world.printed, world.sending.capability.id);
});

test("17.99 · `library read <contract number>` of a shared number still lists a contract whose link has been retired, saying it has no live story and naming the link, the others' lines unchanged", async (t) => {
  const world = await threeShareANumber(t);
  await assertListedWithoutAStory(world, world.scanned, world.link.id);
});

test("17.99 · `library read <contract number>` of a shared number still lists a contract whose capability is live but whose story has been retired, saying it has no live story and naming the story, the others' lines unchanged", async (t) => {
  const world = await threeShareANumber(t);
  await assertListedWithoutAStory(world, world.billed, world.billing.story.id);
});

test("17.99 · `library read <contract number> --project` of a shared number lists that project's contracts under its name, and the next step names --project only when another project is read", async (t) => {
  const { library, product, productName, read, part } = await numberedWorld(t);
  const sending = await part("Parcel sending", "Label form");
  const printed = await library.addContract({ title: "3.2 · The label prints the sender's name and street", capability: sending.capability.id });
  const billing = await part("Parcel billing", "Weight band");
  const billed = await library.addContract({ title: "3.2 · The invoice lists each weight in grams", capability: billing.capability.id });
  const quoting = await part("Parcel quoting", "Price form", product);
  const priced = await product.addContract({ title: "3.2 · The quote names its currency", capability: quoting.capability.id });
  const booking = await part("Parcel booking", "Collection slot", product);
  const dated = await product.addContract({ title: "3.2 · The booking says the day of collection", capability: booking.capability.id });
  const ids = (text: string) => [...new Set(text.match(/contract_[0-9a-f]+/g))].sort();

  const own = await read(["3.2"]);
  assert.deepEqual(ids(own.text), [printed.id, billed.id].sort(), own.text);
  assert.doesNotMatch(own.text, /^project /m, own.text);
  assert.deepEqual(own.next?.map((step) => step.command), ["library read <id>"], own.text);

  const other = await read(["3.2"], { project: productName });
  assert.equal(other.text.split("\n")[0], `project ${productName}:`, other.text);
  assert.deepEqual(ids(other.text), [priced.id, dated.id].sort(), other.text);
  assert.deepEqual(other.next?.map((step) => step.command), ["library read <id> --project <project>"], other.text);

  await assert.rejects(read(["3.2"], { field: "title", project: productName }), (error: unknown) => {
    assert.ok(error instanceof VerbRefusal, String(error));
    assert.equal(error.message, other.text);
    return true;
  });
});

test("17.100 · `library read <contract number>` of a number no live contract's title carries is refused as no record of that name, naming the project searched", async (t) => {
  const { library, product, productName, project, folder, read, part } = await numberedWorld(t);
  const sending = await part("Parcel sending", "Label form");
  await library.addContract({ title: "17.98 · The label carries the recipient's postcode in capitals", capability: sending.capability.id });
  await library.addContract({ title: "17.99 · The customs slip says what 17.6 says", capability: sending.capability.id });
  const overtaken = await library.addContract({ title: "17.44 · The label carries the van's number", capability: sending.capability.id });
  await library.retire(overtaken.id, "Vans are not tracked");
  const elsewhere = await part("Parcel quoting", "Price form", product);
  await product.addContract({ title: "8.1 · The quote names its currency", capability: elsewhere.capability.id });
  const said = (ids: string[], options: Parameters<typeof read>[1] = {}) => read(ids, options).then(
    (answer) => `answered: ${answer.text}`,
    (error: unknown) => (error instanceof VerbRefusal ? error.message : `failed: ${String(error)}`),
  );
  const none = (number: string, name = project) => `no record "${number}" in project "${name}"`;

  assert.deepEqual(
    {
      never: await said(["9.99"]),
      retiredOnly: await said(["17.44"]),
      shorter: await said(["17.9"]),
      longer: await said(["17.980"]),
      tail: await said(["7.98"]),
      onlyMentioned: await said(["17.6"]),
      two: await said(["9.99", "8.1"]),
      field: await said(["9.99"], { field: "title" }),
      written: await said(["9.99"], { field: "title", out: "title.txt" }),
      inProduct: await said(["17.98"], { project: productName }),
      heldOnlyByProduct: await said(["8.1"]),
    },
    {
      never: none("9.99"),
      retiredOnly: none("17.44"),
      shorter: none("17.9"),
      longer: none("17.980"),
      tail: none("7.98"),
      onlyMentioned: none("17.6"),
      two: `${none("9.99")}\n${none("8.1")}`,
      field: none("9.99"),
      written: none("9.99"),
      inProduct: none("17.98", productName),
      heldOnlyByProduct: none("8.1"),
    },
  );
  assert.equal(existsSync(path.join(folder, "title.txt")), false, "no file is written");
});
