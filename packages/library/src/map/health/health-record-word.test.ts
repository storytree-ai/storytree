import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { describe, test } from "node:test";

import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { mounted, type DoorWords } from "../../door/commands/verbs.js";
import { connect as connectLibrary } from "../../index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { withLibrary } from "../../testing/with-library.js";
import { capabilityStatus } from "./index.js";
import { BACKENDS, type Library, smallPlan } from "./testing/health-record.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("5.6 a capability's word is proposed while its flag is on, until it has a contract and every one is verified passing (healthy) or any is verified failing (unhealthy), its reason naming the others while only some pass; once the flag is off it is healthy, unhealthy or untested from the verified column alone", () => withLibrary(backend, async ({ health, work }) => {
    const { story, capability, contract, sibling } = await smallPlan(work);
    const third = await work.addContract({ title: "Trims the spaces round an address", capability: capability.id });
    const read = async (id: string) => {
      const found = (await health.annotate()).stories.flatMap((each) => each.capabilities).find((each) => each.id === id)!;
      const item = (await health.worklist()).find((each) => each.capability === id);
      assert.deepEqual(item && { status: item.status, why: item.why }, found.why && { status: found.status, why: found.why }, "the worklist carries the tree's word and reason, and only a capability that has one");
      return found.why === undefined ? { status: found.status } : { status: found.status, why: found.why };
    };
    const inOrder = (await health.annotate()).stories[0]!.capabilities[0]!.contracts.map(({ id }) => id);
    const notBuilt = (...missing: string[]) => ({ status: "proposed", why: { reason: "not built", mover: "agent", contracts: inOrder.filter((id) => missing.includes(id)) } });
    const unhealthy = (failing: string, since: string) => ({ status: "unhealthy", why: { reason: "failing", mover: "agent", contracts: [failing], since } });

    assert.deepEqual(await read(capability.id), notBuilt(), "flag on, none verified: it names no contract");
    for (const each of [contract, sibling, third]) await health.reportHealth(each.id, "passing");
    assert.deepEqual(await read(capability.id), notBuilt(), "flag on, reported passing alone: still proposed, naming none");

    await health.recordVerified(contract.id, "passing");
    assert.deepEqual(await read(capability.id), notBuilt(sibling.id, third.id), "flag on, one of three passing: it names exactly the two still missing");
    await health.recordVerified(sibling.id, "passing");
    await health.recordVerified(third.id, "not-checked", { skip: "owner" });
    assert.deepEqual(await read(capability.id), notBuilt(third.id), "flag on, a skipped contract is still missing");

    await health.recordVerified(third.id, "passing");
    assert.deepEqual(await read(capability.id), { status: "healthy" }, "flag on, every contract verified passing");
    assert.deepEqual(await health.worklist(), [], "a healthy capability is off the worklist");
    assert.equal((await health.annotate()).stories[0]!.capabilities[0]!.proposed, true, "control: its flag is still on");

    await health.recordVerified(third.id, "not-checked");
    assert.deepEqual(await read(capability.id), notBuilt(third.id), "flag on, one no longer verified passing: proposed again");
    await health.recordVerified(sibling.id, "not-checked");
    const failed = await health.recordVerified(third.id, "failing");
    assert.deepEqual(await read(capability.id), unhealthy(third.id, failed.at), "flag on, any verified failing, another not verified");

    const red = await work.addCapability({ title: "Password rules", story: story.id });
    const refuses = await work.addContract({ title: "Refuses a short password", capability: red.id });
    await work.addContract({ title: "Refuses a common password", capability: red.id });
    const broke = await health.recordVerified(refuses.id, "failing");
    assert.deepEqual(await read(red.id), unhealthy(refuses.id, broke.at), "flag on, one failing and none passing");

    const empty = await work.addCapability({ title: "Nothing promised", story: story.id });
    assert.deepEqual(await read(empty.id), notBuilt(), "flag on, no contracts");
    await health.recordUnclaimed(empty.id, "passing");
    assert.deepEqual(await read(empty.id), notBuilt(), "flag on, no contracts: tests no contract claims passing do not release the word");

    const parent = await work.addCapability({ title: "Sign-up page", story: story.id });
    const child = await work.addCapability({ title: "Sign-up button", story: story.id });
    const shows = await work.addContract({ title: "Shows the button", capability: child.id });
    await health.recordVerified(shows.id, "passing");
    const flat = await work.projectTree();
    const nested = { ...flat, stories: flat.stories.map((each) => ({ ...each, capabilities: each.capabilities.map((node) => (node.id === child.id ? { ...node, parent: parent.id } : node)) })) };
    const inTree = (await health.annotate(nested)).stories[0]!.capabilities;
    const wordOf = (id: string) => inTree.find((each) => each.id === id)!;
    assert.equal(wordOf(child.id).status, "healthy", "control: the capability inside passes");
    assert.deepEqual({ status: wordOf(parent.id).status, why: wordOf(parent.id).why }, notBuilt(), "flag on, no contracts of its own: a nested capability's passing contracts do not release the word");

    await health.recordVerified(sibling.id, "passing");
    await health.recordVerified(third.id, "passing");
    await work.setProposed(capability.id, false);
    assert.deepEqual(await read(capability.id), { status: "healthy" }, "flag off, every contract verified passing");
    const again = await health.recordVerified(sibling.id, "failing");
    assert.deepEqual(await read(capability.id), unhealthy(sibling.id, again.at), "flag off, any contract verified failing");
    await health.recordVerified(sibling.id, "not-checked");
    assert.equal((await read(capability.id)).status, "untested", "flag off, a contract with no verified result");

    const fresh = await work.addCapability({ title: "Welcome email", story: story.id });
    const reported = await work.addContract({ title: "Sends the welcome email", capability: fresh.id });
    await work.setProposed(fresh.id, false);
    await health.reportHealth(reported.id, "passing");
    assert.equal((await read(fresh.id)).status, "untested", "flag off, reported passing, nothing verified");

    await work.setProposed(capability.id, true);
    assert.deepEqual(await read(capability.id), notBuilt(sibling.id), "switched back on with one not verified: proposed again, naming it");
    await health.recordVerified(sibling.id, "passing");
    assert.deepEqual(await read(capability.id), { status: "healthy" }, "switched back on, every contract verified passing");
  }));

  const nestedPlan = async ({ health, work }: Library) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const page = await work.addCapability({ title: "Sign-up page", story: story.id });
    const button = await work.addCapability({ title: "Sign-up button", story: story.id });
    const form = await work.addContract({ title: "Shows the form", capability: page.id });
    const sends = await work.addContract({ title: "Sends on a click", capability: button.id });
    const flat = await work.projectTree();
    const nested = { ...flat, stories: flat.stories.map((each) => ({ ...each, capabilities: each.capabilities.map((node) => (node.id === button.id ? { ...node, parent: page.id } : node)) })) };
    const readPage = async () => {
      const { status, why } = (await health.annotate(nested)).stories[0]!.capabilities.find((each) => each.id === page.id)!;
      return { status, why };
    };
    return { button, form, sends, readPage };
  };

  test("5.6 with its flag on, a capability of a built story whose own contracts do not fail reads unhealthy once a contract of a capability nested in it is verified failing, its reason failing inside that capability", () => withLibrary(backend, async (library) => {
    const { button, form, sends, readPage } = await nestedPlan(library);
    await library.health.recordVerified(form.id, "not-checked");
    const failed = await library.health.recordVerified(sends.id, "failing");
    assert.deepEqual(await readPage(), { status: "unhealthy", why: { reason: "failing", mover: "agent", contracts: [sends.id], inside: [{ capability: button.id, title: "Sign-up button" }], since: failed.at } });
  }));

  test("5.6 with its flag on, a capability of a built story stays proposed, naming no contract, while its own contracts all pass and a contract of a capability nested in it is not verified", () => withLibrary(backend, async (library) => {
    const { form, readPage } = await nestedPlan(library);
    await library.health.recordVerified(form.id, "passing");
    assert.deepEqual(await readPage(), { status: "proposed", why: { reason: "not built", mover: "agent", contracts: [] } });
  }));

  test("5.6 with its flag on, a capability of a built story with no contracts reads unhealthy and failing when its tests no contract claims read failing", () => withLibrary(backend, async ({ health, work }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const empty = await work.addCapability({ title: "Nothing promised", story: story.id });
    const reading = await health.recordUnclaimed(empty.id, "failing", { note: "0/1 tests passed" });
    const why = { reason: "failing", mover: "agent", contracts: [], since: reading.at };
    const [found] = (await health.annotate()).stories[0]!.capabilities;
    assert.deepEqual({ status: found!.status, why: found!.why }, { status: "unhealthy", why });
    assert.deepEqual((await health.worklist()).map((item) => ({ capability: item.capability, status: item.status, why: item.why, failure: item.failure })), [{ capability: empty.id, status: "unhealthy", why, failure: "0/1 tests passed" }]);
  }));
});

test("5.6 the word of a capability, from whether its flag still holds the word and its contracts' verified states", () => {
  assert.equal(capabilityStatus(true, ["passing"]), "proposed");
  assert.equal(capabilityStatus(false, ["passing", "passing"]), "healthy");
  assert.equal(capabilityStatus(false, ["passing", "failing", "not-checked"]), "unhealthy");
  assert.equal(capabilityStatus(false, ["passing", "not-checked"]), "untested");
  assert.equal(capabilityStatus(false, []), "untested", "no contracts, nothing verified");
});

test("5.44 [postgres] a contract added to a healthy capability by a session holding its increment on a branch is in the live plan at once: the capability is not healthy, its reason naming that contract, until the contract is verified passing", async () => {
  const name = uniqueProjectName();
  const storytree = await connectLibrary({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(name);
    const create = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === "new")!;
    const words: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
    const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const story = await library.addStory({ title: "Visitor can sign up" });
    const increment = await library.addIncrement({ arc: arc.id, title: "Promise more", objective: "Add a contract", body: "Red then green" });
    await library.advanceIncrement(increment.id, "active");
    const context: LibraryVerbContext = {
      library, project: name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
      claims: async () => [{ session: "lane", increment: increment.id, since: "2026-12-29T08:00:00.000Z", branch: "claude/promise-more", holder: "live" }],
      testedNumbers: async () => ({ tested: [], untested: [] }),
    };
    const read = async (id: string) => {
      const { status, why, contracts } = (await library.projectTree()).stories[0]!.capabilities.find((each) => each.id === id)!;
      return { word: why === undefined ? { status } : { status, reason: why.reason, contracts: why.contracts }, planned: contracts.map((each) => each.id) };
    };

    for (const flag of ["off", "on"] as const) {
      const form = await library.addCapability({ title: `Email form, flag ${flag}`, story: story.id });
      if (flag === "off") await library.setProposed(form.id, false);
      const first = await library.addContract({ title: "Rejects a bad email", capability: form.id });
      await library.recordVerified(first.id, "passing");
      assert.deepEqual(await read(form.id), { word: { status: "healthy" }, planned: [first.id] }, `flag ${flag}: healthy before the new contract`);

      const made = await create.act({ "<kind>": "contract", "<fields>": { capability: form.id, title: "Refuses a blank address" } }, context, words);
      const added = /^Wrote contract (contract_[0-9a-f]{12})\b/.exec(made.text)?.[1];
      assert.ok(added !== undefined, `the contract is written, not left waiting: ${made.text}`);
      assert.equal(((await library.get(increment.id))?.fields as { pending?: unknown[] }).pending, undefined, "nothing waits on the increment");
      const notHealthy = flag === "on" ? { status: "proposed", reason: "not built", contracts: [added] } : { status: "untested", reason: "no test names it", contracts: [added] };
      assert.deepEqual(await read(form.id), { word: notHealthy, planned: [first.id, added] }, `flag ${flag}: not healthy at once, naming the new contract`);
      await library.reportHealth(added, "passing");
      assert.deepEqual((await read(form.id)).word, notHealthy, `flag ${flag}: a reported pass does not make it healthy`);

      await library.recordVerified(added, "passing");
      assert.deepEqual((await read(form.id)).word, { status: "healthy" }, `flag ${flag}: healthy again once the new contract is verified passing`);
    }
  } finally {
    try {
      await storytree.close();
    } finally {
      await dropTestDatabases([`storytree_${name}`]);
    }
  }
});
