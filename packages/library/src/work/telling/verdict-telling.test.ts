import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { HealthRecord } from "../../map/index.js";
import { later, onlyHealth, smallPlan } from "../../map/health/testing/health-record.js";
import type { FieldsOf } from "../../records/index.js";
import { arcMessages } from "../in-flight/arc-messages.js";
import { BACKENDS } from "../in-flight/testing/work-in-flight.js";
import { WorkInFlight } from "../in-flight/work-in-flight.js";
import { fyiMethods } from "../questions/fyi-inbox.js";
import { VerdictTelling } from "./verdict-telling.js";
import { withLibrary } from "../../testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("32.5 a contract's verified verdict that turns failing, or stays failing after a fix it was waiting on, records an FYI with its cause, what is being done and the reason broken; an unheard still-red FYI folds a later still-red for the same contract and released work into itself with the count and latest time; a turn to passing records its own, with no reason; a verdict that stays as it was records none", () => withLibrary(backend, async ({ work, flight, records }) => {
    const health = new HealthRecord(records, work, flight);
    const { capability, contract, sibling } = await smallPlan(work);
    const told = async (act: () => Promise<unknown>) => {
      const before = new Set((await records.list("fyi")).map(({ id }) => id));
      await act();
      return (await records.list("fyi")).filter(({ id }) => !before.has(id)).map(({ fields }) => fields);
    };

    assert.deepEqual(await told(() => health.recordVerified(contract.id, "passing", { by: "run 1" })), [], "a first passing verdict tells nothing");
    const [red, ...extra] = await told(() => health.recordVerified(contract.id, "failing", { by: "run 2", note: "0/1 tests passed; first failure: bad@ accepted" }));
    assert.deepEqual(extra, [], "one FYI for the flip");
    assert.equal(red!.about, contract.id);
    assert.equal(red!.reason, "broken", "a red is something broken");
    for (const said of ["Rejects a bad email", "failing", "bad@ accepted", "Being done: no open increment covers it, so the session manager triages it on its next run."]) assert.ok(`${red!.title} ${red!.what}`.includes(said), `the red FYI says ${said}`);
    assert.ok(!red!.what.includes("nothing routed"), red!.what);
    assert.deepEqual(await told(() => health.recordVerified(contract.id, "failing", { by: "run 3" })), [], "a verdict that stays red tells nothing more");
    assert.deepEqual(await told(() => health.recordVerified(contract.id, "not-checked", { by: "run 4", skip: "other", was: { state: "failing", at: new Date().toISOString() } })), [], "a not-checked reading tells nothing");
    assert.deepEqual(await told(() => health.recordVerified(contract.id, "failing", { by: "run 5" })), [], "nor does red again after it, the verdict it kept");

    const arc = await flight.createArc({ title: "Fix sign-up", intent: "An intent", endState: "An end state" });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const fix = await flight.addIncrement({ arc: arc.id, title: "Fix the email check", objective: "Do it", body: "The steps.", capabilities: [capability.id], waitsFor: [{ releaser: "event", note: "the next run", checkBack: tomorrow }] });
    await later();
    const linked = await flight.addIncrement({ arc: arc.id, title: "Re-check the email rule", objective: "Do it", body: "The steps.", links: [contract.id] });
    await later();
    const owned = await flight.addIncrement({ arc: arc.id, title: "Approve the email wording", objective: "Do it", body: "The steps.", links: [contract.id], waitsFor: [{ releaser: "owner", note: "sign off the wording", why: "the form ships" }] });
    const from = new Date().toISOString();
    const [uncured, ...more] = await told(() => health.recordVerified(contract.id, "failing", { by: "run 6", note: "still accepts bad@" }));
    assert.deepEqual(more, [], "a fix that did not cure it is told once");
    assert.equal(uncured!.reason, "broken");
    for (const said of ["still accepts bad@", fix.id, "Fix the email check", linked.id]) assert.ok(`${uncured!.title} ${uncured!.what}`.includes(said), `the uncured FYI says ${said}`);
    assert.ok(uncured!.what.endsWith(`Being done: routed to ${fix.id} (Fix the email check, ready), ${linked.id} (Re-check the email rule, ready), ${owned.id} (Approve the email wording, held).`), uncured!.what);
    assert.deepEqual(await told(() => health.recordVerified(contract.id, "failing", { by: "run 7" })), [], "with nothing released, red again tells nothing");

    const stillRed = async () => (await records.list("fyi")).filter(({ fields }) => fields.about === contract.id && fields.title.startsWith("Still red after a fix"));
    const rewait = () => flight.addWaitFor(fix.id, { releaser: "event", note: "the next run", checkBack: tomorrow });
    const without = (what: string) => what.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "");
    const [first] = await stillRed();
    assert.ok(!/\b2\b/.test(without(first!.fields.what)), "one still-red verdict carries no count of two");

    await later();
    await rewait();
    assert.deepEqual(await told(() => health.recordVerified(contract.id, "failing", { by: "run 7b", note: "retry still accepts bad@" })), [], "a later still-red releasing the same work records no new FYI");
    const folded = await stillRed();
    assert.deepEqual(folded.map(({ id }) => id), [first!.id], "it folds into the unheard one");
    assert.equal(folded[0]!.fields.at, (await health.health(contract.id)).verified.at, "which now says the latest verdict's time");
    const { what } = folded[0]!.fields;
    assert.ok(/\b2\b/.test(without(what)) && /still[- ]red/i.test(what), `and says it carries two still-red verdicts: ${what}`);
    assert.ok(what.includes("retry still accepts bad@"), "and the latest verdict's note");
    assert.equal(folded[0]!.fields.reason, "broken", "the folded one still names it");
    assert.ok(what.endsWith(`Being done: routed to ${fix.id} (Fix the email check, ready), ${linked.id} (Re-check the email rule, ready), ${owned.id} (Approve the email wording, held).`), what);
    assert.ok((await records.history({ id: first!.id })).length > 1, "the earlier version stays in history");

    const reworded = what.replace(/It carries 2 still-red verdicts\./, "Two verdicts are folded here.");
    assert.notEqual(reworded, what, "the count sentence was there to reword");
    assert.ok(!/It carries/.test(reworded) && reworded.includes(`on the run ${fix.id} waited for`), "the reworded text holds no count sentence, only what finds it");
    await records.edit(first!.id, { what: reworded });
    await later();
    await rewait();
    assert.deepEqual(await told(() => health.recordVerified(contract.id, "failing", { by: "run 7b2", note: "third still accepts bad@" })), [], "a third still-red releasing the same work records no new FYI");
    const thrice = await stillRed();
    assert.deepEqual(thrice.map(({ id }) => id), [first!.id], "it folds into the same unheard one, whatever its text now says");
    const { what: third } = thrice[0]!.fields;
    assert.ok(/\b3\b/.test(without(third)) && !/\b2\b/.test(without(third)) && /still[- ]red/i.test(third), `and says it carries three still-red verdicts, the count kept as data not read back from its sentence: ${third}`);
    assert.ok(third.includes("third still accepts bad@"), "and the latest verdict's note");

    await records.edit(first!.id, { heardAt: new Date().toISOString() });
    await later();
    await rewait();
    const [afterHeard, ...rest] = await told(() => health.recordVerified(contract.id, "failing", { by: "run 7c", note: "heard, then still accepts bad@" }));
    assert.deepEqual(rest, [], "one FYI once the earlier one is heard");
    assert.ok(afterHeard!.title.startsWith("Still red after a fix") && afterHeard!.what.includes("heard, then still accepts bad@"), "a new FYI, not a fold into the heard one");
    assert.equal(((await records.get(first!.id))?.fields as { what?: string }).what, third, "the heard FYI is left as it was");

    const other = await flight.addIncrement({ arc: arc.id, title: "Tighten the email check", objective: "Do it", body: "The steps.", links: [contract.id], waitsFor: [{ releaser: "event", note: "the next run", checkBack: tomorrow }] });
    const [elsewhere, ...rather] = await told(() => health.recordVerified(contract.id, "failing", { by: "run 7d", note: "different work released" }));
    assert.deepEqual(rather, [], "one FYI for work released that the unheard one did not carry");
    assert.ok(elsewhere!.title.startsWith("Still red after a fix") && elsewhere!.what.includes(other.id), "a new FYI naming the other work, not a fold");
    assert.equal((await stillRed()).length, 3);

    const counts = new Map((await records.list("fyi")).map(({ id, fields }) => [id, fields.what]));
    await flight.tellUntold(from);
    assert.deepEqual(new Map((await records.list("fyi")).map(({ id, fields }) => [id, fields.what])), counts, "telling untold adds no FYI and changes none of the folded one's count");

    const offeredAboutIt = async () => (await fyiMethods(records).offeredFyis()).filter(({ fields }) => fields.about === contract.id).map(({ fields }) => fields.title);
    assert.ok((await offeredAboutIt()).some((title) => title.startsWith("Still red after a fix")), "while red, it reaches the owner");
    const [green, ...again] = await told(() => health.recordVerified(contract.id, "passing", { by: "run 8" }));
    assert.deepEqual(again, [], "one FYI for the return");
    assert.equal(green!.about, contract.id);
    assert.ok(!("reason" in green!), "nothing is broken any more");
    assert.deepEqual(await offeredAboutIt(), [], "it hides the reds it replaces and does not reach him itself");
    for (const said of ["Rejects a bad email", "passing"]) assert.ok(`${green!.title} ${green!.what}`.includes(said), `the green FYI says ${said}`);
    assert.deepEqual(await told(() => health.recordVerified(contract.id, "passing", { by: "run 9" })), [], "a verdict that stays green tells nothing more");
    assert.deepEqual(await told(() => health.reportHealth(sibling.id, "failing")), [], "an agent's report is no verdict");
    assert.equal(((await records.get(fix.id))?.fields as { waitsFor?: unknown }).waitsFor, undefined, "the release 10.44 does is unchanged");
  }));

  test("32.5 an unheard still-red FYI written with no reason names the reason broken, and reaches the owner, once a later still-red folds into it", () => withLibrary(backend, async ({ work, flight, records }) => {
    const health = new HealthRecord(records, work, flight);
    const { capability, contract } = await smallPlan(work);
    await health.recordVerified(contract.id, "failing", { by: "run 1" });
    const arc = await flight.createArc({ title: "Fix sign-up", intent: "An intent", endState: "An end state" });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const fix = await flight.addIncrement({ arc: arc.id, title: "Fix the email check", objective: "Do it", body: "The steps.", capabilities: [capability.id], waitsFor: [{ releaser: "event", note: "the next run", checkBack: tomorrow }] });
    await later();
    await health.recordVerified(contract.id, "failing", { by: "run 2", note: "still accepts bad@" });
    const stillRed = async () => (await records.list("fyi")).filter(({ fields }) => fields.about === contract.id && fields.title.startsWith("Still red after a fix"));
    const offered = async () => (await fyiMethods(records).offeredFyis()).filter(({ fields }) => fields.about === contract.id && fields.title.startsWith("Still red after a fix")).map(({ id }) => id);
    const [first, ...others] = await stillRed();
    assert.deepEqual(others, [], "one still-red FYI to start from");
    await records.edit(first!.id, { reason: undefined });
    const [unreasoned] = await stillRed();
    assert.ok(!("reason" in unreasoned!.fields), "it now stands as one written before FYIs named a reason");
    assert.deepEqual(await offered(), [], "which does not reach the owner");

    await later();
    await flight.addWaitFor(fix.id, { releaser: "event", note: "the next run", checkBack: tomorrow });
    await health.recordVerified(contract.id, "failing", { by: "run 3", note: "retry still accepts bad@" });
    const folded = await stillRed();
    assert.deepEqual(folded.map(({ id }) => id), [first!.id], "the later still-red folds into it");
    assert.ok(folded[0]!.fields.what.includes("retry still accepts bad@"), folded[0]!.fields.what);
    assert.equal(folded[0]!.fields.reason, "broken", "the fold names what is broken");
    assert.deepEqual(await offered(), [first!.id], "so it reaches the owner");
  }));

  test("32.11 a verdict FYI the telling writes about a contract (Red, Green again, Still red after a fix) names as replaces every earlier verdict FYI about that contract not already replaced, heard or not, and a Green again also every other FYI about the contract, from any writer, written at or after the Red that opened the run of verdicts (that Red live or replaced), so the arc's messages hold only the newest verdict; one already replaced is not named again, and a Red or Still red after a fix replaces only verdict FYIs, an FYI about the contract written before that Red and a verdict or other FYI on another contract are untouched", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const health = new HealthRecord(records, work, flight);
    const inbox = fyiMethods(records);
    const { capability, contract, sibling } = await smallPlan(work);
    const arc = await flight.createArc({ title: "Fix sign-up", intent: "An intent", endState: "An end state" });
    const project = { name: "storytree", transactions, records } as unknown as Parameters<typeof arcMessages>[0];
    const told = async (act: () => Promise<unknown>) => {
      const before = new Set((await records.list("fyi")).map(({ id }) => id));
      await act();
      return (await records.list("fyi")).filter(({ id }) => !before.has(id));
    };
    const replacesOf = async (id: string) => (await records.get(id))!.fields as FieldsOf<"fyi">;
    const live = async (about: string) => {
      await inbox.placeFyis((await inbox.unplacedFyis()).map(({ id }) => id), arc.id);
      return (await arcMessages(project, arc.id)).filter(({ record }) => (record.fields as FieldsOf<"fyi">).about === about).map(({ record }) => record.id).sort();
    };
    const one = async (act: () => Promise<unknown>, title: string) => {
      const [fyi, ...rest] = await told(act);
      assert.deepEqual(rest, [], `one FYI for ${title}`);
      assert.ok(fyi!.fields.title.startsWith(title), `${title}, not ${fyi!.fields.title}`);
      await later();
      return fyi!;
    };

    await health.recordVerified(sibling.id, "passing", { by: "run 1" });
    await health.recordVerified(contract.id, "passing", { by: "run 1" });
    const sibRed = await one(() => health.recordVerified(sibling.id, "failing", { by: "run 2" }), "Red");
    const note = await inbox.recordFyi({ title: "Owner note", what: "Check the wording", about: contract.id, by: "person:owner" });
    await later();
    const red = await one(() => health.recordVerified(contract.id, "failing", { by: "run 2" }), "Red");
    assert.equal((await replacesOf(red.id)).replaces, undefined, "the first verdict has nothing earlier to replace");
    const session = await inbox.recordFyi({ title: "Why it is red", what: "The factory clone is stale", about: contract.id, by: "session:build" });
    await later();
    const owner = await inbox.recordFyi({ title: "Owner during the red", what: "Still wrong", about: contract.id, by: "person:owner" });
    await later();
    const elsewhere = await inbox.recordFyi({ title: "Sibling note during the red", what: "Unrelated", about: sibling.id, by: "session:build" });
    await later();
    assert.deepEqual(await live(contract.id), [note.id, red.id, session.id, owner.id].sort());

    const green = await one(() => health.recordVerified(contract.id, "passing", { by: "run 3" }), "Green again");
    assert.deepEqual([...(await replacesOf(green.id)).replaces ?? []].sort(), [red.id, session.id, owner.id].sort(), "a Green again replaces the Red before it and the other FYIs about the contract written during the red, a person's included, not the one written before the Red");
    assert.deepEqual(await live(contract.id), [note.id, green.id].sort(), "only the newest verdict, and the note written before the red, stay on the arc's messages");

    const afterGreen = await inbox.recordFyi({ title: "After the green", what: "Noted", about: contract.id, by: "session:build" });
    await later();
    const redAgain = await one(() => health.recordVerified(contract.id, "failing", { by: "run 4" }), "Red");
    assert.deepEqual((await replacesOf(redAgain.id)).replaces, [green.id], "a Red replaces the Green again before it, and not the Red the Green again already replaced, nor an FYI that is no verdict");
    assert.deepEqual(await live(contract.id), [note.id, afterGreen.id, redAgain.id].sort());
    const midRed = await inbox.recordFyi({ title: "Mid red", what: "Looking into it", about: contract.id, by: "session:build" });
    await later();

    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const wait = { releaser: "event", note: "the next run", checkBack: tomorrow } as const;
    const fix = await flight.addIncrement({ arc: arc.id, title: "Fix the email check", objective: "Do it", body: "The steps.", capabilities: [capability.id], waitsFor: [wait] });
    await later();
    await inbox.markFyisHeard([redAgain.id]);
    const still = await one(() => health.recordVerified(contract.id, "failing", { by: "run 5", note: "still accepts bad@" }), "Still red after a fix");
    assert.deepEqual((await replacesOf(still.id)).replaces, [redAgain.id], "a Still red after a fix replaces the Red before it, heard or not, and not the FYI written after that Red");
    assert.deepEqual(await live(contract.id), [note.id, afterGreen.id, midRed.id, still.id].sort());

    await flight.addWaitFor(fix.id, wait);
    assert.deepEqual(await told(() => health.recordVerified(contract.id, "failing", { by: "run 6", note: "retry still accepts bad@" })), [], "a still-red folded into the unheard one writes no new FYI");
    assert.deepEqual((await replacesOf(still.id)).replaces, [redAgain.id], "and the folded one still replaces what it did");
    assert.deepEqual(await live(contract.id), [note.id, afterGreen.id, midRed.id, still.id].sort());

    await later();
    const greenAgain = await one(() => health.recordVerified(contract.id, "passing", { by: "run 7" }), "Green again");
    assert.deepEqual([...(await replacesOf(greenAgain.id)).replaces ?? []].sort(), [still.id, midRed.id].sort(), "a Green again replaces the Still red before it and the FYI written after the Red the Still red replaced, and not the Red the Still red already replaced, nor the FYI written before that Red");
    assert.deepEqual(await live(contract.id), [note.id, afterGreen.id, greenAgain.id].sort());

    assert.deepEqual(await live(sibling.id), [sibRed.id, elsewhere.id].sort(), "a verdict and another FYI on another contract stay on the arc's messages");
    const named = (await records.list("fyi")).flatMap(({ fields }) => fields.replaces ?? []);
    assert.ok(![sibRed.id, elsewhere.id, note.id, afterGreen.id].some((id) => named.includes(id)), "and no verdict FYI names it, an FYI on it, or an FYI about the contract from before the run's Red as replaced");
    assert.equal((await replacesOf(sibRed.id)).replaces, undefined);
  }));

  test("32.6 a verified verdict's turn since a given time that told nothing, its writer's role refusing the FYI (3.20), is told at the verdict's own time: red, green again, and a fix it was waiting on released as still red; a turn told when it was written, a verdict that stayed as it was and a second telling tell nothing more", () => withLibrary(backend, async ({ work, flight, records }) => {
    const health = new HealthRecord(records, work, flight);
    const ci = new HealthRecord(onlyHealth(records), work);
    const onCi = (id: string, state: "passing" | "failing", by: string) =>
      ci.recordVerified(id, state, { by, source: "ci" }).catch((error: { code?: string }) => {
        if (error.code !== "42501") throw error;
      });
    const { capability, contract, sibling } = await smallPlan(work);
    const gone = await work.addContract({ title: "Retired since", capability: capability.id });
    for (const id of [contract.id, sibling.id, gone.id]) await health.recordVerified(id, "passing", { by: "run 1" });
    await later();
    const from = new Date().toISOString();
    const fyis = async () => (await records.list("fyi")).map(({ fields }) => fields).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    const verdictAt = async (id: string) => (await health.health(id)).verified.at!;

    await onCi(gone.id, "failing", "CI run 2");
    await records.retire(gone.id, "no longer promised");
    await onCi(contract.id, "failing", "CI run 2");
    const redAt = await verdictAt(contract.id);
    const redRows = (await health.healthHistory(contract.id)).length;
    await onCi(contract.id, "failing", "CI run 3");
    assert.equal((await health.healthHistory(contract.id)).length, redRows, "a repeated failing CI verdict adds no history row");
    await health.recordVerified(sibling.id, "failing", { by: "a local run" });
    await onCi(sibling.id, "passing", "CI run 4");
    const greenAt = await verdictAt(sibling.id);
    const arc = await flight.createArc({ title: "Fix sign-up", intent: "An intent", endState: "An end state" });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const fix = await flight.addIncrement({ arc: arc.id, title: "Fix the email check", objective: "Do it", body: "The steps.", capabilities: [capability.id], waitsFor: [{ releaser: "event", note: "the next run", checkBack: tomorrow }] });
    const before = new Set((await fyis()).map((fyi) => `${fyi.about} ${fyi.at} ${fyi.title}`));

    const turns = await flight.tellUntold(from);
    assert.deepEqual(turns.map(({ contract: id, at }) => [id, at]), [[contract.id, redAt], [sibling.id, greenAt]], "the red and the green again CI could not tell; not the turn told locally, nor a retired contract's");
    const told = (await fyis()).filter((fyi) => !before.has(`${fyi.about} ${fyi.at} ${fyi.title}`));
    assert.equal(told.length, 2);
    const toldAbout = new Map(told.map((fyi) => [fyi.about, fyi]));
    assert.deepEqual(new Map([...toldAbout].map(([about, { at }]) => [about, at])), new Map([[contract.id, redAt], [sibling.id, greenAt]]), "one FYI each, at the verdict's own time, in no promised order: the two can share a millisecond");
    for (const said of ["Red", "Rejects a bad email", "CI run 2"]) assert.ok(`${toldAbout.get(contract.id)!.title} ${toldAbout.get(contract.id)!.what}`.includes(said), `the red FYI says ${said}`);
    for (const said of ["Green again", "Accepts a plus address", "CI run 4"]) assert.ok(`${toldAbout.get(sibling.id)!.title} ${toldAbout.get(sibling.id)!.what}`.includes(said), `the green FYI says ${said}`);
    assert.deepEqual(((await records.get(fix.id))?.fields as { waitsFor?: unknown[] }).waitsFor, [{ releaser: "event", note: "the next run", checkBack: tomorrow }], "a fix made to wait after the red is not released by it");

    const rowsBeforeRepeat = (await health.healthHistory(contract.id)).length;
    await later();
    await onCi(contract.id, "failing", "CI run 5");
    assert.equal((await health.healthHistory(contract.id)).length, rowsBeforeRepeat, "the repeat that releases the fix adds no history row: the current record carries it");
    const [uncured, ...more] = await flight.tellUntold(from);
    assert.deepEqual(more, [], "only the red the fix waited on is new");
    assert.deepEqual(uncured!.released, [fix.id], "the fix it waited on is released");
    assert.equal(((await records.get(fix.id))?.fields as { waitsFor?: unknown[] }).waitsFor, undefined);
    assert.ok((await fyis()).some(({ about, title }) => about === contract.id && title.startsWith("Still red after a fix")));

    const recheck = await flight.addIncrement({ arc: arc.id, title: "Re-check the plus address", objective: "Do it", body: "The steps.", links: [sibling.id], waitsFor: [{ releaser: "event", note: "the next run", checkBack: tomorrow }] });
    const unreleased = await fyis();
    const telling = new VerdictTelling(records);
    const alone = { afterVerdict: telling.afterVerdict.bind(telling), routed: async () => new Set<string>(), parked: async () => new Map<string, never>(), openWork: async () => new Map<string, never>() };
    await new HealthRecord(records, work, alone).recordVerified(sibling.id, "failing", { by: "a run with no work in flight" });
    assert.equal((await fyis()).length, unreleased.length + 1, "a writer with no work in flight tells the red but releases nothing");
    const [releasing, ...others] = await flight.tellUntold(from);
    assert.deepEqual(others, []);
    assert.deepEqual(releasing!.released, [recheck.id], "the red already told releases the work it could not");
    assert.equal((await fyis()).length, unreleased.length + 1, "and is not told twice");

    const count = (await fyis()).length;
    assert.deepEqual(await flight.tellUntold(from), [], "told once, never again");
    assert.equal((await fyis()).length, count);

    await later();
    const after = new Date().toISOString();
    await later();
    await flight.addWaitFor(fix.id, { releaser: "event", note: "the next run", checkBack: tomorrow });
    await health.recordVerified(contract.id, "failing", { by: "a later local run", note: "folded after the cut" });
    const foldedFyis = async () => (await fyis()).map(({ title, what, at }) => `${title} ${at} ${what}`);
    const folded = await foldedFyis();
    assert.ok(folded.some((line) => line.includes("folded after the cut")), "the later still-red folded into the FYI told before the cut");
    assert.deepEqual(await flight.tellUntold(after), [], "a fold since the cut tells nothing new");
    assert.deepEqual(await foldedFyis(), folded, "and changes no FYI");
    assert.deepEqual(await flight.tellUntold(after), [], "told again, nothing");
    assert.deepEqual(await foldedFyis(), folded);
  }));

  test("32.9 a failing verified verdict naming a flaky test parks one investigation increment for that test, on that test's own arc, or attaches the flake as evidence to the investigation already open for it; telling again adds nothing, and a failing verdict naming no flaky test parks none", () => withLibrary(backend, async ({ work, flight, records }) => {
    const health = new HealthRecord(records, work, flight);
    const ci = new HealthRecord(onlyHealth(records), work);
    const onCi = (id: string, state: "passing" | "failing", note: string, flaky?: string[]) =>
      ci.recordVerified(id, state, { by: "storytree test run on CI", source: "ci", note, ...(flaky === undefined ? {} : { flaky }) }).catch((error: { code?: string }) => {
        if (error.code !== "42501") throw error;
      });
    const { story, contract, sibling } = await smallPlan(work);
    const flaky = "email form › 1.1 rejects a bad email";
    const first = "a".repeat(40);
    const second = "b".repeat(40);
    const from = new Date().toISOString();
    const open = async () => (await records.list("increment")).filter(({ fields }) => fields.status !== "closed");

    await onCi(contract.id, "failing", `0/1 tests passed; first failure: timed out, at commit ${first}`, [flaky]);
    await onCi(sibling.id, "failing", `0/1 tests passed; first failure: timed out, at commit ${first}`, [flaky]);
    assert.equal((await health.health(contract.id)).verified.state, "failing", "a flake still records red");
    assert.deepEqual(await open(), [], "CI's role parks nothing itself");
    await flight.tellUntold(from);
    const [investigation, ...extra] = await open();
    assert.deepEqual(extra, [], "the first flake of a test parks one investigation, however many contracts its test fails");
    const { fields } = investigation!;
    for (const said of [flaky, first, "fix the test", "question", "retryStep"]) assert.ok(`${fields.title} ${fields.objective} ${fields.body}`.includes(said), `the investigation says ${said}`);
    assert.ok(fields.links?.includes(contract.id), "it links the contract the flake turned red");
    const arc = await records.get(fields.arc);
    assert.deepEqual((arc?.fields as { stories?: string[] }).stories, [story.id], "on the test's own arc, under its story");
    assert.ok((await records.list("fyi")).some(({ fields: fyi }) => fyi.about === contract.id && fyi.what.includes(investigation!.id)), "the red FYI names the investigation");

    await onCi(contract.id, "passing", `1/1 tests passed, at commit ${first}`);
    await later();
    await onCi(contract.id, "failing", `0/1 tests passed; first failure: timed out again, at commit ${second}`, [flaky]);
    await flight.tellUntold(from);
    await flight.tellUntold(from);
    const [same, ...more] = await open();
    assert.deepEqual(more, [], "a second flake of the same test parks no second investigation");
    assert.equal(same!.id, investigation!.id);
    const body = same!.fields.body;
    assert.ok(body.includes(second) && body.includes("timed out again"), "the repeat is attached to it as evidence");
    assert.equal(body.split("\n").filter((line) => line.includes(second)).length, 1, "telling again attaches it once");

    await onCi(sibling.id, "passing", `1/1 tests passed, at commit ${second}`);
    await later();
    await onCi(sibling.id, "failing", `0/1 tests passed; first failure: a real break, at commit ${second}`);
    await flight.tellUntold(from);
    assert.deepEqual((await open()).map(({ id }) => id), [investigation!.id], "a red no passing run of its commit passed parks no investigation");

    await flight.closeIncrement(investigation!.id, { disposition: "withdrawn", note: "the test was fixed" });
    await onCi(contract.id, "passing", `1/1 tests passed, at commit ${second}`);
    await later();
    await onCi(contract.id, "failing", `0/1 tests passed; first failure: timed out, at commit ${"c".repeat(40)}`, [flaky]);
    await flight.tellUntold(from);
    const [next, ...others] = await open();
    assert.deepEqual(others, []);
    assert.notEqual(next!.id, investigation!.id, "once its investigation is closed, a new flake parks a new one");
    assert.equal(next!.fields.arc, fields.arc, "on the same test's arc");

    const elsewhere = { test: flaky, story: story.id, seen: "PR #9 at abc1234", evidence: "PR #9 at abc1234: retried as random", found: "The watcher retried PR #9 for it", by: "the watcher" };
    assert.equal(await flight.investigateFlake(elsewhere), next!.id);
    assert.equal(await flight.investigateFlake(elsewhere), next!.id);
    const [held] = await open();
    assert.equal(held!.fields.body.split("\n").filter((line) => line.includes("PR #9 at abc1234")).length, 1, "its evidence is added once");
    const fresh = await flight.investigateFlake({ ...elsewhere, test: "a test own health never saw flake", contract: contract.id });
    const parked = (await open()).find(({ id }) => id === fresh)!;
    assert.ok(parked.fields.body.includes("the watcher") && parked.fields.links?.includes(contract.id), "a test first found elsewhere parks its investigation, saying who parked it");
    assert.notEqual(parked.fields.arc, fields.arc, "on that test's own arc");
  }));

  test("32.9 a flake of a test whose file name an open increment on another arc names in its title joins that increment, once, and parks no arc; once the test has an open investigation on its own arc, that one is joined instead", () => withLibrary(backend, async ({ work, flight, records }) => {
    const { story } = await smallPlan(work);
    const file = "packages/forms/src/email.test.ts";
    const seen = (at: string) => ({ test: file, story: story.id, seen: at, evidence: `${at}: timed out`, found: "The watcher retried it", by: "the watcher" });
    const arcs = async () => (await records.list("arc")).length;
    const bodyOf = async (id: string) => (await records.get(id))!.fields as { body: string; arc: string };
    const otherArc = await flight.createArc({ title: "Fix the email form", intent: "An intent", endState: "An end state" });
    const named = await flight.addIncrement({ arc: otherArc.id, title: "Stop email.test.ts timing out", objective: "Do it", body: "The steps." });
    const arcsBefore = await arcs();

    assert.equal(await flight.investigateFlake(seen("PR #1 at aaa1111")), named.id, "the open increment naming the test's file is joined");
    assert.equal(await flight.investigateFlake(seen("PR #1 at aaa1111")), named.id);
    assert.equal(await arcs(), arcsBefore, "no arc is made for the test");
    assert.equal((await bodyOf(named.id)).body.split("\n").filter((line) => line.includes("PR #1 at aaa1111")).length, 1, "its evidence is added once");
    assert.equal((await records.list("increment")).length, 1, "and no increment is parked");

    await flight.closeIncrement(named.id, { disposition: "withdrawn", note: "not it" });
    await later();
    const own = await flight.investigateFlake(seen("PR #2 at bbb2222"));
    assert.notEqual(own, named.id);
    assert.notEqual((await bodyOf(own!)).arc, otherArc.id, "with no open increment to join, the test's own arc parks one");
    await later();
    const other = await flight.addIncrement({ arc: otherArc.id, title: "Stop email.test.ts timing out, again", objective: "Do it", body: "The steps." });

    assert.equal(await flight.investigateFlake(seen("PR #3 at ccc3333")), own, "the test's own open investigation is joined, not another arc's increment naming the file");
    assert.ok((await bodyOf(own!)).body.includes("PR #3 at ccc3333"));
    assert.ok(!(await bodyOf(other.id)).body.includes("PR #3 at ccc3333"), "the other arc's increment gets no evidence");
  }));

  test("32.9 a flake investigation parked in storytree's own project carries a queue-time capability prediction, a non-blank none-needed reason or a capabilities list, where an open parking naming neither is refused", () => withLibrary(backend, async ({ work, records }) => {
    const { story } = await smallPlan(work);
    const own = new WorkInFlight(records, work, "storytree");
    const id = await own.investigateFlake({ test: "packages/forms/src/email.test.ts", story: story.id, seen: "PR #1 at aaa1111", evidence: "PR #1 at aaa1111: timed out", found: "The watcher retried it", by: "the watcher" });
    assert.ok(id !== undefined, "the investigation is parked");
    const fields = (await records.get(id))!.fields as { noneNeeded?: string; capabilities?: string[] };
    assert.ok((fields.noneNeeded ?? "").trim() !== "" || (fields.capabilities ?? []).length > 0, `the parked increment carries a prediction: ${JSON.stringify(fields)}`);
  }));

  test("32.12 the one investigation of a flaky test records the test it fixes: a newly parked one has fixesTest equal to the flake's test, an unmarked open increment on the test's own arc that is joined is marked with it, and an increment joined only because its title names the test is not marked", () => withLibrary(backend, async ({ work, flight, records }) => {
    const { story } = await smallPlan(work);
    const file = "packages/forms/src/email.test.ts";
    const seen = (at: string, test = file) => ({ test, story: story.id, seen: at, evidence: `${at}: timed out`, found: "The watcher retried it", by: "the watcher" });
    const markOf = async (id: string) => (await records.get(id))!.fields as { arc: string; fixesTest?: string };

    const parked = await flight.investigateFlake(seen("PR #1 at aaa1111"));
    assert.equal((await markOf(parked!)).fixesTest, file, "a new investigation records the test it fixes");

    await flight.closeIncrement(parked!, { disposition: "withdrawn", note: "not it" });
    await later();
    const unmarked = await flight.addIncrement({ arc: (await markOf(parked!)).arc, title: "Look again at the email form tests", objective: "Do it", body: "The steps.", noneNeeded: "Test work" });
    assert.equal((await markOf(unmarked.id)).fixesTest, undefined, "an increment parked by hand on the arc is unmarked");
    assert.equal(await flight.investigateFlake(seen("PR #2 at bbb2222")), unmarked.id, "the unmarked open increment on the test's own arc is joined");
    assert.equal((await markOf(unmarked.id)).fixesTest, file, "joining it marks it with the test it fixes");

    const otherFile = "packages/forms/src/phone.test.ts";
    const otherArc = await flight.createArc({ title: "Fix the phone form", intent: "An intent", endState: "An end state" });
    const named = await flight.addIncrement({ arc: otherArc.id, title: "Stop phone.test.ts timing out", objective: "Do it", body: "The steps.", noneNeeded: "Test work" });
    assert.equal(await flight.investigateFlake(seen("PR #3 at ccc3333", otherFile)), named.id, "the increment whose title names the test is joined");
    assert.equal((await markOf(named.id)).fixesTest, undefined, "an increment joined only by its title is not marked: another arc's work is not the test's investigation");
  }));

  test("32.12 no way to set an increment's fixesTest is offered: parking one and editing one with it leave it unmarked", () => withLibrary(backend, async ({ work, flight, records }) => {
    await smallPlan(work);
    const arc = await flight.createArc({ title: "Fix sign-up", intent: "An intent", endState: "An end state" });
    const fields = { arc: arc.id, objective: "Do it", body: "The steps.", noneNeeded: "Test work" };
    const test = "packages/forms/src/email.test.ts";
    await flight.addIncrement({ ...fields, title: "Fix the email check", fixesTest: test } as never).catch(() => undefined);
    const plain = await flight.addIncrement({ ...fields, title: "Fix the phone check" });
    await flight.editIncrement(plain.id, { fixesTest: test } as never).catch(() => undefined);
    const marked = (await records.list("increment")).filter(({ fields: stored }) => (stored as { fixesTest?: string }).fixesTest !== undefined);
    assert.deepEqual(marked.map(({ id }) => id), [], "neither parking with fixesTest nor editing with it marks an increment");
  }));

  test("32.10 a flake whose verdict predates the landed close of its test's investigation parks nothing and adds no evidence when told again; a flake verdict after that close parks a new investigation on the same arc", () => withLibrary(backend, async ({ work, flight, records }) => {
    const health = new HealthRecord(records, work, flight);
    const ci = new HealthRecord(onlyHealth(records), work);
    const onCi = (id: string, state: "passing" | "failing", note: string, flaky?: string[]) =>
      ci.recordVerified(id, state, { by: "storytree test run on CI", source: "ci", note, ...(flaky === undefined ? {} : { flaky }) }).catch((error: { code?: string }) => {
        if (error.code !== "42501") throw error;
      });
    const { contract } = await smallPlan(work);
    const flaky = "email form › 1.1 rejects a bad email";
    const first = "a".repeat(40);
    const second = "b".repeat(40);
    const third = "c".repeat(40);
    const from = new Date().toISOString();
    const open = async () => (await records.list("increment")).filter(({ fields }) => fields.status !== "closed");
    const increments = async () => (await records.list("increment")).map(({ id, updatedAt, fields }) => ({ id, updatedAt, fields })).sort((a, b) => a.id.localeCompare(b.id));

    await onCi(contract.id, "failing", `0/1 tests passed; first failure: timed out, at commit ${first}`, [flaky]);
    await flight.tellUntold(from);
    const [investigation] = await open();
    await onCi(contract.id, "passing", `1/1 tests passed, at commit ${first}`);
    await later();
    await onCi(contract.id, "failing", `0/1 tests passed; first failure: timed out, at commit ${second}`, [flaky]);
    await later();
    await flight.closeIncrement(investigation!.id, { disposition: "landed", pr: "1055" });
    const closed = await increments();

    await flight.tellUntold(from);
    assert.deepEqual(await open(), [], "a flake whose verdict predates the landed close parks no investigation, told again or told late");
    assert.deepEqual(await increments(), closed, "and adds its evidence to no increment");

    await later();
    await onCi(contract.id, "passing", `1/1 tests passed, at commit ${second}`);
    await later();
    await onCi(contract.id, "failing", `0/1 tests passed; first failure: timed out, at commit ${third}`, [flaky]);
    await flight.tellUntold(from);
    const [next, ...others] = await open();
    assert.deepEqual(others, [], "one investigation for the flake after the close");
    assert.notEqual(next!.id, investigation!.id);
    assert.equal(next!.fields.arc, investigation!.fields.arc, "a flake verdict after the landed close parks a new investigation on the same test's arc");
    const body = next!.fields.body;
    assert.ok(body.includes(third), "its evidence is the flake after the close");
    assert.ok(!body.includes(first) && !body.includes(second), "and no flake that predates the close");
  }));
});
