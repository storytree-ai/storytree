// Capability 5 · Health record
import assert from "node:assert/strict";
import { test } from "node:test";

import { MissingReferenceError } from "../../records/index.js";
import { capabilityWhy, wordAndWhy, type HealthColumn } from "./index.js";
import { BACKENDS, contractOn, later, NO_CONTRACT, OBSERVED, smallPlan } from "./testing/health-record.js";

for (const backend of BACKENDS) {
  const contract = contractOn(backend);

  contract("5.8", "a capability that is not healthy carries its reason in the annotated tree, and a healthy one none", async ({ health, work }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    const whyOf = async () => (await health.annotate()).stories[0]!.capabilities.find(({ id }) => id === capability.id)!.why;
    const elsewhere = await work.addCapability({ title: "Elsewhere", story: capability.fields.story });
    await health.recordVerified((await work.addContract({ title: "Checked elsewhere", capability: elsewhere.id })).id, "passing");
    assert.deepEqual(await whyOf(), { reason: "not built", mover: "agent", contracts: [] });
    await work.setProposed(capability.id, false);
    const inOrder = (await health.annotate()).stories[0]!.capabilities.find(({ id }) => id === capability.id)!.contracts.map(({ id }) => id);
    assert.deepEqual(inOrder.toSorted(), [contract.id, sibling.id].toSorted());
    assert.deepEqual(await whyOf(), { reason: "no test names it", mover: "agent", contracts: inOrder }, "in the capability's order");
    await health.recordVerified(contract.id, "passing");
    await work.editContract(sibling.id, { proof: { by: "agentic-user-acceptance-testing", reason: "Only a user's eye can tell." } });
    assert.deepEqual(await whyOf(), { reason: "acceptance test not run", mover: "agent", contracts: [sibling.id] }, "proved by acceptance testing, never recorded");
    const owner = await health.recordVerified(sibling.id, "not-checked", { skip: "owner" });
    assert.deepEqual(await whyOf(), { reason: "needs owner", mover: "owner", contracts: [sibling.id], since: owner.at });
    await health.recordVerified(sibling.id, "passing");
    assert.equal(await whyOf(), undefined, "healthy: no reason");
  });
  contract("5.10", "in a project whose health nothing verifies, a built capability carries no reason, is marked as shown by the agent's report, says so, and is off the worklist", async ({ health, work }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    const annotated = async () => {
      const tree = await health.annotate();
      return { tree, capability: tree.stories[0]!.capabilities[0]! };
    };
    assert.deepEqual((await annotated()).capability.why, { reason: "not built", mover: "agent", contracts: [] }, "not built is the agent's to build, verified or not");
    await work.setProposed(capability.id, false);
    await health.reportHealth(contract.id, "passing");
    await health.reportHealth(sibling.id, "passing");

    const unverified = await annotated();
    assert.equal(unverified.tree.unverified, true, "no verified entry anywhere in the project");
    assert.equal(unverified.capability.why, undefined, "no reason the agent could act on");
    assert.equal(unverified.capability.reportOnly, true);
    assert.equal(wordAndWhy(unverified.capability), "the agent reports passing; storytree does not check this project's tests yet");
    assert.deepEqual(await health.worklist(), [], "nothing for an agent to move");

    await health.recordVerified(contract.id, "passing");
    const verified = await annotated();
    assert.equal("unverified" in verified.tree, false);
    assert.equal("reportOnly" in verified.capability, false);
    assert.deepEqual(verified.capability.why, { reason: "no test names it", mover: "agent", contracts: [sibling.id] }, "once something verifies the project, today's reasons");
  });

  contract("5.9", "the health worklist lists each capability not healthy with its reason and since when, oldest first, leaving off one an open increment lists among its capabilities", async ({ health, work, flight }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const untested = await work.addCapability({ title: "Thank-you page", story: story.id });
    const failing = await work.addCapability({ title: "Email form", story: story.id });
    const check = await work.addContract({ title: "2.1 · Rejects a bad email", capability: failing.id });
    await later();
    const proposed = await work.addCapability({ title: "Password rules", story: story.id });
    const healthy = await work.addCapability({ title: "Sign-up button", story: story.id });
    const shown = await work.addContract({ title: "4.1 · Shows the button", capability: healthy.id });
    await later();
    const routed = await work.addCapability({ title: "Welcome email", story: story.id });
    for (const built of [untested, failing, healthy, routed]) await work.setProposed(built.id, false);
    await health.recordVerified(shown.id, "passing");
    await later();
    const failed = await health.recordVerified(check.id, "failing");
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
    const fix = await flight.addIncrement({ arc: arc.id, title: "Send the welcome email", objective: "Test it", body: "Red then green", capabilities: [routed.id] });

    const listed = await health.worklist();
    assert.deepEqual(listed.map(({ capability, title, story: of, status, why, since }) => ({ capability, title, story: of, status, reason: why.reason, mover: why.mover, since })), [
      { capability: untested.id, title: "1 · Thank-you page", story: story.id, status: "untested", reason: "no test names it", mover: "agent", since: untested.createdAt },
      { capability: proposed.id, title: "3 · Password rules", story: story.id, status: "proposed", reason: "not built", mover: "agent", since: proposed.createdAt },
      { capability: failing.id, title: "2 · Email form", story: story.id, status: "unhealthy", reason: "failing", mover: "agent", since: failed.at },
    ], "oldest first by since: a recorded reason's time, else the capability's own; the healthy one and the routed one left off");
    assert.deepEqual(listed[2]!.why.contracts, [check.id]);

    await flight.closeIncrement(fix.id, { disposition: "landed", pr: "1" });
    assert.deepEqual((await health.worklist()).map(({ capability }) => capability), [untested.id, proposed.id, routed.id, failing.id], "its route closed, it is offered again");
  });
  contract("5.30", "a capability a settled owner question records its answer leaves unbuilt is routed by that question: off the health worklist while the question stands", async ({ health, work, flight }) => {
    const { capability } = await smallPlan(work);
    const arc = await flight.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state" });
    const question = await flight.raiseQuestion({ arc: arc.id, title: "Build social sign-in?", stakes: "Sign-in", statement: "Build it now?", context: "It is retired", options: "A. Build it. B. Leave it unbuilt." });
    const offered = async (): Promise<boolean> => (await health.worklist()).some((item) => item.capability === capability.id);
    assert.equal(await offered(), true, "not built, and nothing routes it");

    await flight.settleQuestion(question.id, { answer: "Just leave it as unbuilt" });
    assert.equal(await offered(), true, "settled without recording what it leaves unbuilt, it routes nothing");
    await flight.editQuestion(question.id, { unbuilt: [capability.id] });
    assert.equal(await offered(), false, "its answer leaves it unbuilt, so the question routes it");

    await flight.retireQuestion(question.id, "Asked in error");
    assert.equal(await offered(), true, "the question gone, it is offered again");
  });

  contract("5.31", "a live reading recorded for a contract proved by observability is its verified state: passing while within its freshness, not re-run once older, failing when it saw a fail", async ({ health, work, records }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    await work.setProposed(capability.id, false);
    await health.recordVerified(sibling.id, "passing");
    await work.editContract(contract.id, { proof: OBSERVED });
    const reading = await health.recordObserved(contract.id, "passing", { machine: "mint", evidence: "12 lines from mint and the laptop read back in order" });
    const hours = (count: number): Date => new Date(Date.parse(reading.at) + count * 3_600_000);
    const verified = async (now: Date): Promise<HealthColumn> => (await health.health(contract.id, { now })).verified;
    const whyAt = async (now: Date) => (await health.worklist({ now })).find((item) => item.capability === capability.id)?.why;

    assert.deepEqual(await verified(hours(47)), { state: "passing", by: OBSERVED.watcher, at: reading.at, note: "12 lines from mint and the laptop read back in order, taken on mint", source: "local" }, "within its freshness it passes, saying the watcher, the machine and the evidence");
    assert.equal(await whyAt(hours(47)), undefined, "and its capability is healthy");
    assert.equal((await health.annotate(undefined, undefined, hours(47))).stories[0]!.capabilities[0]!.status, "healthy");

    const stale = await verified(hours(49));
    assert.deepEqual({ state: stale.state, was: stale.was, by: stale.by }, { state: "not-checked", was: { state: "passing", at: reading.at }, by: OBSERVED.watcher }, "older than its freshness it is not re-run, never passing on an old reading");
    assert.match(stale.note ?? "", /^not re-run: its newest live reading, at .*, is older than its freshness of 2 days: 12 lines from mint and the laptop read back in order, taken on mint$/);
    assert.deepEqual(await whyAt(hours(49)), { reason: "not re-run", mover: "agent", contracts: [contract.id], since: reading.at });
    assert.equal((await health.annotate(undefined, undefined, hours(49))).stories[0]!.capabilities[0]!.status, "untested");
    await work.editContract(contract.id, { proof: { ...OBSERVED, freshness: "50h" } });
    assert.equal((await verified(hours(49))).state, "passing", "a freshness in hours: 50 hours covers 49");
    assert.equal((await verified(hours(51))).state, "not-checked", "and not 51");
    await work.editContract(contract.id, { proof: { ...OBSERVED, freshness: "1h" } });
    assert.match((await verified(hours(2))).note ?? "", /older than its freshness of 1 hour: /, "one hour, said in the singular");
    await work.editContract(contract.id, { proof: { ...OBSERVED, freshness: "1d" } });
    assert.equal((await verified(hours(23))).state, "passing");
    assert.match((await verified(hours(25))).note ?? "", /older than its freshness of 1 day: /, "one day, said in the singular");
    await work.editContract(contract.id, { proof: OBSERVED });
    const told = async () => (await records.list("fyi")).filter(({ fields }) => fields.about === contract.id).map(({ fields }) => fields.title);
    assert.deepEqual(await told(), [], "a passing reading tells nothing");

    await later();
    const failed = await health.recordObserved(contract.id, "failing", { machine: "laptop", evidence: "the box's lines did not reach the laptop" });
    const after = (count: number): Date => new Date(Date.parse(failed.at) + count * 3_600_000);
    assert.equal((await verified(after(1))).state, "failing", "a reading that saw it fail fails it");
    assert.equal((await verified(after(100))).state, "failing", "and it stays failing until a reading passes");
    assert.equal((await whyAt(after(1)))?.reason, "failing");
    assert.deepEqual(await told(), ["Red: 1.1 · Rejects a bad email"], "a reading that turns red tells the owner, as a test run's verdict does");
    await later();
    await health.recordObserved(contract.id, "passing", { machine: "mint", evidence: "seen again" });
    assert.deepEqual((await told()).toSorted(), ["Green again: 1.1 · Rejects a bad email", "Red: 1.1 · Rejects a bad email"], "and one that turns green again");
    await assert.rejects(health.recordObserved("contract_000000000000", "passing", { machine: "mint", evidence: "seen" }), MissingReferenceError, "a reading for no live contract is refused");

    await assert.rejects(health.recordObserved(sibling.id, "passing", { machine: "mint", evidence: "seen" }), /is not proved by observability as proof/, "a reading for a contract another proof proves is refused");
  });

  contract("5.32", "for a contract proved by observability a test run's skip or pass does not stand in for its live reading, a test's fail still fails it, and with no reading its reason is no live reading", async ({ health, work }) => {
    const { capability, contract, sibling } = await smallPlan(work);
    await work.setProposed(capability.id, false);
    await health.recordVerified(sibling.id, "passing");
    await work.editContract(contract.id, { proof: OBSERVED });
    const whyOf = async () => (await health.annotate()).stories[0]!.capabilities[0]!.why;
    assert.deepEqual(await whyOf(), { reason: "no live reading", mover: "agent", contracts: [contract.id] }, "never read, its reason is no live reading, not a missing test");

    await health.recordVerified(contract.id, "passing", { by: "storytree test run on CI", source: "ci" });
    assert.equal((await health.health(contract.id)).verified.state, "not-checked", "a test's pass does not stand in for a live reading");
    assert.deepEqual(await whyOf(), { reason: "no live reading", mover: "agent", contracts: [contract.id] });

    const reading = await health.recordObserved(contract.id, "passing", { machine: "mint", evidence: "seen" });
    await health.recordVerified(contract.id, "not-checked", { by: "storytree test run on CI", source: "ci", skip: "other", was: { state: "passing", at: reading.at }, note: "not re-run: its live test skipped" });
    assert.equal((await health.health(contract.id)).verified.state, "passing", "CI's skip of a live-only test does not count against it");
    assert.equal(await whyOf(), undefined);

    await health.recordVerified(contract.id, "failing", { by: "storytree test run on CI", source: "ci", note: "1 failed" });
    const red = (await health.health(contract.id)).verified;
    assert.deepEqual({ state: red.state, note: red.note }, { state: "failing", note: "1 failed" }, "a test's fail still fails it");
  });

  contract("5.11", "a capability whose every contract carrying its reason a run in progress will record says it waits on that run; once the run records it, or the run's time is up, it is offered by what it records", async ({ health, work }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const bad = await work.addContract({ title: "1.1 · Rejects a bad email", capability: form.id });
    const plus = await work.addContract({ title: "1.2 · Accepts a plus address", capability: form.id });
    await later();
    const page = await work.addCapability({ title: "Thank-you page", story: story.id });
    const shown = await work.addContract({ title: "2.1 · Shows thanks", capability: page.id });
    for (const built of [form, page]) await work.setProposed(built.id, false);
    await health.recordVerified(bad.id, "passing");
    await later();
    const run = { by: "storytree test run on CI", note: "Own health run at commit abc123 in progress" };
    const pending = await health.markVerifiedPending(plus.id, run);
    await later();
    const newer = await health.markVerifiedPending(shown.id, run);
    assert.deepEqual(await health.health(plus.id), { reported: { state: "not-checked" }, verified: { state: "not-checked" } }, "a pending mark is no verdict");

    const waiting = await health.worklist();
    assert.deepEqual(waiting.map(({ capability, why, waits }) => ({ capability, reason: why.reason, waits })), [
      { capability: form.id, reason: "no test names it", waits: { since: pending.at, by: run.by, note: run.note } },
      { capability: page.id, reason: "no test names it", waits: { since: newer.at, by: run.by, note: run.note } },
    ], "held back, saying the run they wait on");
    const recording = new Date(Date.parse(newer.at) + 60 * 60 * 1000);
    assert.equal((await health.worklist({ now: recording })).filter(({ waits }) => waits !== undefined).length, 2, "a run an hour into recording, inside Own health's time limit, still holds them");
    const ended = new Date(Date.parse(newer.at) + 2 * 60 * 60 * 1000);
    assert.deepEqual((await health.worklist({ now: ended })).map(({ waits }) => waits), [undefined, undefined], "a run past its time waits for nothing");

    await later();
    await health.recordVerified(plus.id, "passing");
    await health.recordVerified(shown.id, "failing");
    assert.deepEqual((await health.worklist()).map(({ capability, why, waits }) => ({ capability, reason: why.reason, waits })), [
      { capability: page.id, reason: "failing", waits: undefined },
    ], "the run recorded them: the healthy one is off the list, the failing one offered");
  });
  contract("5.12", "a capability whose story's code changed on main after its contracts carrying its reason were last verified waits on that commit's run; once they are verified after it, or the time is up, it is offered by what is recorded", async ({ health, work }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const other = await work.addStory({ title: "Visitor can sign in" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const bad = await work.addContract({ title: "1.1 · Rejects a bad email", capability: form.id });
    const page = await work.addCapability({ title: "Thank-you page", story: story.id });
    const shown = await work.addContract({ title: "2.1 · Shows thanks", capability: page.id });
    const empty = await work.addCapability({ title: "Welcome email", story: story.id });
    const login = await work.addCapability({ title: "Login form", story: other.id });
    await work.addContract({ title: "1.1 · Logs in", capability: login.id });
    for (const built of [form, page, empty, login]) await work.setProposed(built.id, false);
    await later();
    await health.recordVerified(bad.id, "failing");
    await later();
    const merged = { commit: "8c3903b4", at: new Date().toISOString() };
    const changed = new Map([[story.id, merged]]);
    await later();
    const recorded = await health.recordVerified(shown.id, "failing");

    const waiting = await health.worklist({ changed });
    assert.deepEqual(new Map(waiting.map(({ capability, why, waits }) => [capability, { reason: why.reason, held: waits !== undefined }])), new Map([
      [empty.id, { reason: "no test names it", held: false }],
      [login.id, { reason: "no test names it", held: false }],
      [form.id, { reason: "failing", held: true }],
      [page.id, { reason: "failing", held: false }],
    ]), "only the one verified before its story's newest commit waits: one verified since, one in a story that did not change, and one no contract carries are offered");
    const waits = waiting.find(({ capability }) => capability === form.id)!.waits!;
    assert.equal(waits.since, merged.at);
    assert.match(waits.note ?? "", /8c3903b4/, "it says the commit it waits on");
    assert.ok(recorded.at > merged.at);

    const recording = new Date(Date.parse(merged.at) + 2 * 60 * 60 * 1000);
    assert.notEqual((await health.worklist({ changed, now: recording })).find(({ capability }) => capability === form.id)!.waits, undefined, "a commit whose run may still be recording two hours on still holds it");
    const over = new Date(Date.parse(merged.at) + 3 * 60 * 60 * 1000);
    assert.equal((await health.worklist({ changed, now: over })).find(({ capability }) => capability === form.id)!.waits, undefined, "a commit past its run's time waits for nothing");

    await later();
    await health.recordVerified(bad.id, "failing");
    assert.equal((await health.worklist({ changed })).find(({ capability }) => capability === form.id)!.waits, undefined, "verified since the commit: offered by what is recorded");
  });

  contract("5.37", "a capability of a plugin's story whose plugin's main moved at a commit after its carrying contracts were last verified is held with no time limit, its note naming the commit and storytree health plugin <plugin>; one verified at or after that commit is offered by what is recorded", async ({ health, work }) => {
    const story = await work.addStory({ title: "Mick's dev loop" });
    const stale = await work.addCapability({ title: "Guidance check", story: story.id });
    const checked = await work.addContract({ title: "1.1 · Checks the guidance", capability: stale.id });
    const fresh = await work.addCapability({ title: "Plan edges", story: story.id });
    const edges = await work.addContract({ title: "2.1 · Checks the plan's edges", capability: fresh.id });
    for (const built of [stale, fresh]) await work.setProposed(built.id, false);
    await health.recordVerified(checked.id, "failing");
    await later();
    const recorded = await health.recordVerified(edges.id, "failing");
    const moved = { plugin: "micks-dev-loop", commit: "5f1e2d3c", at: recorded.at };
    const plugins = new Map([[story.id, moved]]);
    const days = new Date(Date.parse(moved.at) + 5 * 24 * 60 * 60 * 1000);

    const waiting = await health.worklist({ plugins, now: days });
    assert.deepEqual(new Map(waiting.map(({ capability, why, waits }) => [capability, { reason: why.reason, held: waits !== undefined }])), new Map([
      [stale.id, { reason: "failing", held: true }],
      [fresh.id, { reason: "failing", held: false }],
    ]), "five days on, the one verified before the plugin's commit is still held; the one verified at it is offered");
    const waits = waiting.find(({ capability }) => capability === stale.id)!.waits!;
    assert.equal(waits.since, moved.at);
    assert.match(waits.note ?? "", /5f1e2d3c/, "it names the commit");
    assert.match(waits.note ?? "", /storytree health plugin micks-dev-loop/, "it names the command that reads it again");

    await later();
    await health.recordVerified(checked.id, "failing");
    assert.equal((await health.worklist({ plugins, now: days })).find(({ capability }) => capability === stale.id)!.waits, undefined, "verified since the commit: offered by what is recorded");
  });

  contract("5.14", "a proposed capability with at least one contract and every contract verified passing is on the worklist still not built and the agent's, marked that its contracts already pass; one with no contract or any contract not passing is not so marked", async ({ health, work }) => {
    const { story, capability, contract, sibling } = await smallPlan(work);
    const empty = await work.addCapability({ title: "Nothing promised", story: story.id });
    const itemOf = async (id: string) => (await health.worklist()).find((item) => item.capability === id)!;
    await health.recordVerified(contract.id, "passing");
    assert.equal((await itemOf(capability.id)).contractsPass, undefined, "one contract not verified");
    await health.recordVerified(sibling.id, "passing");
    const passing = await itemOf(capability.id);
    assert.equal(passing.contractsPass, true);
    assert.deepEqual([passing.status, passing.why.reason, passing.why.mover], ["proposed", "not built", "agent"], "its reason and mover unchanged");
    assert.equal((await itemOf(empty.id)).contractsPass, undefined, "no contract");
    await health.recordVerified(sibling.id, "failing");
    assert.equal((await itemOf(capability.id)).contractsPass, undefined, "one failing");
  });

  contract("5.15", "a capability whose every contract carrying \"no test names it\" a test on main names is held back, saying so with main's commit, until a run records it; one with any such contract unnamed on main is offered as before", async ({ health, work }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const bad = await work.addContract({ title: "1.1 · Rejects a bad email", capability: form.id });
    const plus = await work.addContract({ title: "1.2 · Accepts a plus address", capability: form.id });
    const page = await work.addCapability({ title: "Thank-you page", story: story.id });
    const shown = await work.addContract({ title: "2.1 · Shows thanks", capability: page.id });
    const said = await work.addContract({ title: "2.2 · Says the address", capability: page.id });
    const empty = await work.addCapability({ title: "Welcome email", story: story.id });
    for (const built of [form, page, empty]) await work.setProposed(built.id, false);
    await health.recordVerified(bad.id, "passing");
    const named = { commit: "5d1e0a77", at: new Date().toISOString(), contracts: [plus.id, shown.id] };

    const waiting = await health.worklist({ named });
    assert.deepEqual(new Map(waiting.map(({ capability, why, waits }) => [capability, { reason: why.reason, held: waits !== undefined }])), new Map([
      [form.id, { reason: "no test names it", held: true }],
      [page.id, { reason: "no test names it", held: false }],
      [empty.id, { reason: "no test names it", held: false }],
    ]), "held only when a test on main names every contract carrying it; one with a contract unnamed, or none, is offered");
    const waits = waiting.find(({ capability }) => capability === form.id)!.waits!;
    assert.equal(waits.since, named.at);
    assert.match(waits.note ?? "", /5d1e0a77/, "it says main's commit");
    assert.match(waits.note ?? "", /1\.2/, "it names the contract by its number");
    assert.match(waits.note ?? "", /no recorded run/, "it says what it waits on");

    await health.recordVerified(plus.id, "failing");
    await later();
    await health.recordVerified(said.id, "failing");
    assert.deepEqual((await health.worklist({ named })).filter(({ capability }) => capability !== empty.id).map(({ capability, why, waits }) => ({ capability, reason: why.reason, waits })), [
      { capability: form.id, reason: "failing", waits: undefined },
      { capability: page.id, reason: "failing", waits: undefined },
    ], "a run recorded them: offered by what it records, a named test no hold on another reason");
  });

  contract("5.18", "a health worklist item whose reason is failing carries the verified note of the first contract carrying it, with the failure's message that note holds; an item with any other reason carries none", async ({ health, work }) => {
    const { story, capability, contract, sibling } = await smallPlan(work);
    const page = await work.addCapability({ title: "Thank-you page", story: story.id });
    await work.addContract({ title: "Shows thanks", capability: page.id });
    for (const built of [capability, page]) await work.setProposed(built.id, false);
    const note = "0/1 tests passed; first failure: ENOENT: no such file or directory, open 'torn-down.txt', at commit 6c38737";
    await health.recordVerified(sibling.id, "failing", { by: "storytree test run on CI", note });
    await later();
    await health.recordVerified(contract.id, "failing", { by: "storytree test run on CI", note: "1/2 tests passed" });
    const itemOf = async (id: string) => (await health.worklist()).find((item) => item.capability === id)!;
    const failing = await itemOf(capability.id);
    assert.equal(failing.why.reason, "failing");
    assert.equal(failing.failure, (await health.health(failing.why.contracts[0]!)).verified.note, "the first carrying contract's note, in the capability's order");
    assert.equal((await itemOf(page.id)).failure, undefined, "no test names it: no failure to quote");
    await health.recordVerified(contract.id, "passing");
    assert.equal((await itemOf(capability.id)).failure, note, "the one contract still failing says why");
  });

  contract("5.16", "an explored capability of an imported story has no health until it has a contract: no reason, and off the worklist; given a contract, it is read as any capability", async ({ health, work }) => {
    const { added: [app] } = await work.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
    const stats = await work.addCapability({ title: "Stats page", story: app!.id, covers: ["app/stats"] });
    const built = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: built.id });
    const annotated = (await health.annotate()).stories.flatMap((story) => story.capabilities);
    assert.equal(annotated.find(({ id }) => id === stats.id)!.why, undefined, "explored, with nothing promised");
    assert.equal(annotated.find(({ id }) => id === form.id)!.why?.reason, "not built", "a built story's empty capability still has its reason");
    assert.deepEqual((await health.worklist()).map(({ capability }) => capability), [form.id]);
    await work.addContract({ title: "Shows the week's totals", capability: stats.id });
    assert.equal((await health.worklist()).find(({ capability }) => capability === stats.id)?.why.reason, "not built", "a contract puts it on the ordinary ladder");
  });

  contract("5.20", "a capability's reading from tests no contract claims rolls into its verified health, its word and its story's, and when failing makes its reason failing with the reading's note on its worklist item; a not-checked reading counts for nothing, and the reading is refused on anything but a live capability", async ({ health, work }) => {
    const { added: [app] } = await work.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
    const stats = await work.addCapability({ title: "Stats page", story: app!.id, covers: ["app/stats"] });
    const cart = await work.addCapability({ title: "Cart", story: app!.id, covers: ["app/cart"] });
    const totals = await work.addContract({ title: "Shows the week's totals", capability: cart.id });
    await health.recordVerified(totals.id, "passing", { by: "a local test run" });
    const read = async () => {
      const [story] = (await health.annotate()).stories;
      return { story: story!, of: (id: string) => story!.capabilities.find((capability) => capability.id === id)! };
    };
    const before = await read();
    assert.equal(before.of(stats.id).health.verified.state, "not-checked", "control: explored, with nothing promised");
    assert.equal(before.of(stats.id).why, undefined);
    assert.equal(before.story.health.verified.state, "passing", "control: the story reads its one passing contract");

    await health.recordUnclaimed(stats.id, "failing", { by: "a local test run", note: "0/1 tests passed; first failure: assert 3 == 4" });
    const failing = await read();
    assert.equal(failing.of(stats.id).health.verified.state, "failing");
    assert.equal(failing.of(stats.id).unclaimed?.state, "failing", "the reading is shown on the capability");
    assert.equal(failing.of(stats.id).why?.reason, "failing");
    assert.equal(failing.story.health.verified.state, "failing", "the story's roll-up holds it");
    assert.equal((await health.health(stats.id)).verified.state, "failing", "health() reads it as annotate does");
    const item = (await health.worklist()).find(({ capability }) => capability === stats.id);
    assert.equal(item?.why.reason, "failing");
    assert.equal(item?.failure, "0/1 tests passed; first failure: assert 3 == 4");

    await health.recordUnclaimed(cart.id, "failing", { by: "a local test run" });
    assert.equal((await read()).of(cart.id).health.verified.state, "failing");
    assert.equal((await read()).of(cart.id).why?.reason, "failing");
    await health.recordUnclaimed(cart.id, "passing", { by: "a local test run" });
    assert.equal((await read()).of(cart.id).health.verified.state, "passing");
    await health.recordUnclaimed(cart.id, "not-checked", { by: "a local test run" });
    assert.equal((await read()).of(cart.id).health.verified.state, "passing", "not checked leaves its contract's passing standing");
    await health.recordUnclaimed(stats.id, "not-checked", { by: "a local test run" });
    assert.equal((await read()).of(stats.id).health.verified.state, "not-checked");
    assert.equal((await read()).of(stats.id).why, undefined, "back to explored, with nothing promised");

    for (const id of [totals.id, app!.id, NO_CONTRACT]) {
      await assert.rejects(health.recordUnclaimed(id, "failing"), (error) => error instanceof MissingReferenceError && error.field === "node" && error.id === id, id);
    }
  });

  contract("5.21", "an explored capability of an imported story with a verified result tied to it takes its verified word and reason even while proposed; with none tied it stays proposed, and a built story's stays proposed whatever its health", async ({ health, work }) => {
    const { added: [app] } = await work.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
    const retrieval = await work.addCapability({ title: "Retrieval", story: app!.id, covers: ["app/retrieval"] });
    const api = await work.addCapability({ title: "API", story: app!.id, covers: ["app/api"] });
    const unclaimedOnly = await work.addCapability({ title: "Compiler", story: app!.id, covers: ["app/compiler"] });
    const untied = await work.addCapability({ title: "Help", story: app!.id, covers: ["app/help"] });
    const fails = await work.addContract({ title: "Finds what the caller may read", capability: retrieval.id });
    const [passes, open] = [await work.addContract({ title: "Answers a ping", capability: api.id }), await work.addContract({ title: "Pages a list", capability: api.id })];
    await work.addContract({ title: "Shows help", capability: untied.id });
    const built = await smallPlan(work);
    await health.recordVerified(fails.id, "failing", { by: "a local test run" });
    await health.recordVerified(passes.id, "passing", { by: "a local test run" });
    await health.recordUnclaimed(unclaimedOnly.id, "passing", { by: "a local test run" });
    await health.recordVerified(built.contract.id, "failing", { by: "a local test run" });
    const read = async () => new Map((await health.annotate()).stories.flatMap((story) => story.capabilities).map((capability) => [capability.id, capability]));
    let of = await read();
    assert.ok([retrieval, api, unclaimedOnly, untied, built.capability].every(({ id }) => of.get(id)!.proposed), "control: every one is still proposed");
    assert.equal(of.get(retrieval.id)!.status, "unhealthy", "a failing test reads red");
    assert.deepEqual(of.get(retrieval.id)!.why, { reason: "failing", mover: "agent", contracts: [fails.id], since: of.get(retrieval.id)!.contracts[0]!.health.verified.at });
    assert.equal(of.get(api.id)!.status, "untested", "one passing, one with no test: the roll-up says untested");
    assert.deepEqual(of.get(api.id)!.why, { reason: "no test names it", mover: "agent", contracts: [open.id] });
    assert.equal(of.get(unclaimedOnly.id)!.status, "healthy", "tests no contract claims, all passing, read green");
    assert.equal(of.get(unclaimedOnly.id)!.why, undefined);
    assert.equal(of.get(untied.id)!.status, "proposed", "no result tied: still proposed");
    assert.equal(of.get(untied.id)!.why?.reason, "not built");
    assert.equal(of.get(built.capability.id)!.status, "proposed", "a built story's capability stays proposed while its flag is on");
    assert.equal(of.get(built.capability.id)!.why?.reason, "not built");
    await health.recordVerified(passes.id, "failing", { by: "a local test run" });
    of = await read();
    assert.equal(of.get(api.id)!.status, "unhealthy", "and turns red when a tied test fails");
  });
}

test("5.8 one reason per capability that is not healthy, the agent's work ranked before the owner's", () => {
  const c = (id: string, verified: HealthColumn) => ({ id, verified });
  const at = (day: number) => `2026-09-${String(day).padStart(2, "0")}T00:00:00.000Z`;
  const passing = { state: "passing", at: at(1) } as const;
  assert.deepEqual(capabilityWhy(true, [c("a", passing)]), { reason: "not built", mover: "agent", contracts: [] }, "proposed, whatever its health");
  assert.equal(capabilityWhy(false, [c("a", passing)]), undefined, "healthy");
  const failing = c("f", { state: "failing", at: at(20) });
  const notRerun = c("r", { state: "not-checked", at: at(28), was: { state: "failing", at: at(27) } });
  const otherSkip = c("o", { state: "not-checked", at: at(26), skip: "other" });
  const noTest = c("n", { state: "not-checked" });
  const platform = c("p", { state: "not-checked", at: at(25), skip: "platform:win32" });
  const owner = c("w", { state: "not-checked", at: at(24), skip: "owner", was: { state: "failing", at: at(3) } });
  const all = [owner, platform, noTest, otherSkip, notRerun, failing];
  assert.deepEqual(capabilityWhy(false, all), { reason: "failing", mover: "agent", contracts: ["f"], since: at(20) });
  assert.deepEqual(capabilityWhy(false, all.slice(0, 5)), { reason: "not re-run", mover: "agent", contracts: ["o", "r"], since: at(26) }, "an other-kind skip, or an earlier verdict not reproduced");
  assert.deepEqual(capabilityWhy(false, all.slice(0, 3)), { reason: "no test names it", mover: "agent", contracts: ["n"] }, "never recorded: no time");
  assert.deepEqual(capabilityWhy(false, all.slice(0, 2)), { reason: "out of CI's reach", mover: "agent", contracts: ["p"], since: at(25) });
  assert.deepEqual(capabilityWhy(false, [owner, c("a", passing)]), { reason: "needs owner", mover: "owner", contracts: ["w"], since: at(24) }, "an owner skip needs the owner, whatever it last saw");
  assert.deepEqual(capabilityWhy(false, []), { reason: "no test names it", mover: "agent", contracts: [] }, "no contracts");
  const judged = { ...c("u", { state: "not-checked" }), proof: "agentic-user-acceptance-testing" as const };
  assert.deepEqual(capabilityWhy(false, [owner, platform, judged]), { reason: "acceptance test not run", mover: "agent", contracts: ["u"] });
  assert.deepEqual(capabilityWhy(false, [judged, noTest]), { reason: "no test names it", mover: "agent", contracts: ["n"] }, "a test to write ranks first");
  assert.deepEqual(capabilityWhy(false, [{ ...judged, verified: { state: "failing", at: at(9) } }]), { reason: "failing", mover: "agent", contracts: ["u"], since: at(9) }, "a verdict it has speaks for itself");
});
