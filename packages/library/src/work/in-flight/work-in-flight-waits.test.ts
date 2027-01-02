import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { waitUntil } from "@storytree/test-waits";

import { Knowledge } from "../../knowledge/index.js";
import { OBSERVED } from "../../map/health/testing/health-record.js";
import { SchemaError } from "../../records/index.js";
import { withCountedProject } from "../../testing/pg.js";
import { flightOn, WaitLoopError } from "../index.js";
import { ARC, ASK, BACKENDS, BARE_ARC, BARE_WORK, readAt, WORK } from "./testing/work-in-flight.js";
import { withLibrary } from "./testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("10.25 an increment is parked already waiting for the owner, its note written in the parking's one write, so it is never open work without the wait; a wait the owner wait rules refuse, two for one releaser, or one on an increment born closed is refused with nothing written", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const arc = await flight.createArc(ARC);
    const before = await transactions.history();
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    for (const waitsFor of [
      [{ releaser: "owner" as const, note: "run it", why: "it unblocks the work", checkBack: day }],
      [{ releaser: "event" as const, note: "the next release" }],
      [{ releaser: "owner" as const, note: "one", why: "it unblocks the work" }, { releaser: "owner" as const, note: "two", why: "it unblocks the work" }],
    ]) {
      await assert.rejects(flight.addIncrement({ arc: arc.id, ...WORK, waitsFor }), RangeError, JSON.stringify(waitsFor));
    }
    await assert.rejects(flight.addIncrement({ arc: arc.id, ...WORK, waitsFor: [{ releaser: "owner", note: "run it", why: "it unblocks the work" }], outcome: { pr: "#1", disposition: "landed" } }), RangeError, "a closed increment waits for nothing");
    assert.deepEqual(await transactions.history(), before, "nothing was written");

    const parking = new Date().toISOString();
    const install = await flight.addIncrement({ arc: arc.id, ...WORK, waitsFor: [{ releaser: "owner", note: "run the install on the old laptop", why: "it unblocks the work" }] });
    assert.equal((await transactions.history()).length, before.length + 1, "parked and waiting in one write");
    const owner = { releaser: "owner", note: "run the install on the old laptop", why: "it unblocks the work", reviewed: readAt((await flight.waitsFor(install.id))[0]?.reviewed, parking), holds: true };
    assert.deepEqual(await flight.waitsFor(install.id), [owner]);
    assert.deepEqual((await flight.holds()).waitsFor?.[install.id], [owner], "the pool and the claim read it from the start");
    await flight.removeWaitFor(install.id, "owner");
    assert.deepEqual(await flight.waitsFor(install.id), [], "cleared as any owner wait is");
  }));

  test("10.32 a wait that would close a loop across arcs and increments is refused, naming the loop, and nothing is written", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const a = await flight.createArc({ title: "A", ...BARE_ARC });
    const b = await flight.createArc({ title: "B", ...BARE_ARC });
    const a1 = await flight.addIncrement({ arc: a.id, title: "a1", ...BARE_WORK });
    const b1 = await flight.addIncrement({ arc: b.id, title: "b1", ...BARE_WORK });

    const refused = async (waiter: string, blocker: string, loop: readonly string[]): Promise<void> => {
      const history = await transactions.history();
      await assert.rejects(
        flight.addWait(waiter, blocker, "?"),
        (error: unknown) => error instanceof WaitLoopError && JSON.stringify(error.path) === JSON.stringify(loop) && error.message.includes(loop.join(" → ")),
        `${waiter} waiting on ${blocker} closes ${loop.join(" → ")}`,
      );
      assert.deepEqual(await transactions.history(), history, "nothing was written");
    };

    await refused(a1.id, a1.id, [a1.id, a1.id]);
    await refused(a.id, a.id, [a.id, a.id]);
    await flight.addWait(a1.id, b1.id, "needs b1");
    await refused(b1.id, a1.id, [b1.id, a1.id, b1.id]);
    await refused(b.id, a.id, [b1.id, a.id, a1.id, b1.id]);
    const c = await flight.createArc({ title: "C", ...BARE_ARC });
    await flight.addWait(c.id, a.id, "after A");
    await refused(a.id, c.id, [a.id, c.id, a.id]);
  }));

  test("10.33 a wait is cleared from the record that stores it as its blocker lands (an increment) or closes (an arc), with the reason in its history; a failed or withdrawn blocker's wait stays", () => withLibrary(backend, async ({ work, flight, records }) => {
    const mail = await flight.createArc({ title: "Mail", ...BARE_ARC });
    const launch = await flight.createArc({ title: "Launch", ...BARE_ARC });
    await flight.addWait(launch.id, mail.id, "launch needs mail");
    const mailer = await flight.addIncrement({ arc: mail.id, title: "Mailer", ...BARE_WORK });
    const templates = await flight.addIncrement({ arc: mail.id, title: "Templates", ...BARE_WORK });
    const form = await flight.addIncrement({ arc: launch.id, title: "Form", ...BARE_WORK });
    await flight.addWait(form.id, mailer.id, "sends through it");
    await flight.addWait(form.id, templates.id, "uses them");
    const stored = async (id: string): Promise<string[] | undefined> => ((await records.get(id))?.fields as { waits?: { on: string }[] }).waits?.map(({ on }) => on);

    await flight.closeIncrement(mailer.id, { pr: "#1", disposition: "landed" });
    assert.deepEqual(await stored(form.id), [templates.id], "the landed blocker's wait is gone from the record");
    const [cleared] = await records.history({ id: form.id }).then((entries) => entries.slice(-1));
    assert.ok(cleared?.reason?.includes(mailer.id) && /landed/.test(cleared.reason), `its history says why: ${JSON.stringify(cleared)}`);

    await flight.closeIncrement(templates.id, { note: "Not needed", disposition: "withdrawn" });
    assert.deepEqual(await stored(form.id), [templates.id], "a withdrawn blocker's wait stays, holding for good");
    assert.deepEqual(await stored(launch.id), undefined, "its arc closed with its last increment, and the arc wait on it is gone");

    const copy = await flight.createArc({ title: "Copy", ...BARE_ARC });
    await flight.addWait(launch.id, copy.id, "needs the words");
    const question = await flight.raiseQuestion({ arc: copy.id, title: "Tone?", stakes: "The words", statement: "Which tone?", context: "None yet", options: "Warm or plain" });
    await flight.closeIncrement((await flight.addIncrement({ arc: copy.id, title: "Draft", ...BARE_WORK })).id, { pr: "#2", disposition: "landed" });
    assert.deepEqual(await stored(launch.id), [copy.id], "an open question keeps the arc open");
    await flight.settleQuestion(question.id, { answer: "Plain" });
    assert.deepEqual(await stored(launch.id), undefined);

    await flight.correctIncrementClosure(templates.id, { pr: "#3", disposition: "landed" }, "it did land, in #3");
    assert.deepEqual(await stored(form.id), undefined);
    const site = await flight.createArc({ title: "Site", ...BARE_ARC });
    const page = await flight.addIncrement({ arc: site.id, title: "Page", ...BARE_WORK });
    await flight.addIncrement({ arc: site.id, title: "Sketch", outcome: { pr: "#4", disposition: "landed" }, ...BARE_WORK });
    await flight.addWait(launch.id, site.id, "needs a page");
    await flight.moveIncrement(page.id, launch.id, "belongs to the launch");
    assert.deepEqual(await stored(launch.id), undefined);
  }));

  test("10.34 an arc waits on an increment of another arc: the wait holds the arc and its open work until that increment lands, and is cleared when it does", () => withLibrary(backend, async ({ work, flight, records }) => {
    const learner = await flight.createArc({ title: "Learner", ...BARE_ARC });
    const prune = await flight.createArc({ title: "Prune", ...BARE_ARC });
    const learn = await flight.addIncrement({ arc: learner.id, title: "The learner", ...BARE_WORK });
    await flight.addWait(prune.id, learn.id, "the learner says what to prune");
    assert.deepEqual(await flight.waitHolds(prune.id), [{ on: learn.id, reason: "the learner says what to prune", forGood: false }], "an arc with no increments waits on it");
    assert.deepEqual((await flight.holds()).waits[prune.id], [{ on: learn.id, reason: "the learner says what to prune", forGood: false }]);
    const cut = await flight.addIncrement({ arc: prune.id, title: "Cut a door", ...BARE_WORK });
    assert.deepEqual(await flight.waitHolds(cut.id), [{ on: learn.id, reason: "the learner says what to prune", forGood: false }], "its open work waits too");

    await flight.closeIncrement(learn.id, { pr: "#1", disposition: "landed" });
    assert.deepEqual(await flight.waitHolds(prune.id), []);
    assert.deepEqual(await flight.waitHolds(cut.id), []);
    assert.equal(((await records.get(prune.id))?.fields as { waits?: unknown }).waits, undefined, "the landing cleared the arc's stored wait (10.33)");

    const again = await flight.addIncrement({ arc: learner.id, title: "The learner, again", ...BARE_WORK });
    await flight.addWait(prune.id, again.id, "the second pass");
    await flight.closeIncrement(again.id, { note: "Dropped", disposition: "withdrawn" });
    assert.deepEqual(await flight.waitHolds(prune.id), [{ on: again.id, reason: "the second pass", forGood: true }], "a withdrawn blocker holds for good");
  }));

  test("10.35 parking an increment whose capabilities list names one already on another open increment's list is refused, leading with the word refused and naming every such increment, its title and its arc in the one refusal, and the wait on that capability's claim as a way out, unless it is born waiting on that increment, directly or through a chain of waits, or on the claim of every capability they share", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ story: story.id, title: "Form" });
    const checks = await work.addCapability({ story: story.id, title: "Checks" });
    const arc = await flight.createArc(ARC);
    const other = await flight.createArc({ title: "Drain", ...BARE_ARC });
    const first = await flight.addIncrement({ arc: arc.id, title: "Route the form", ...BARE_WORK, capabilities: [form.id] });

    const history = await transactions.history();
    await assert.rejects(
      flight.addIncrement({ arc: other.id, title: "Route the form again", ...BARE_WORK, capabilities: [checks.id, form.id] }),
      (error: unknown) => error instanceof RangeError && error.message.startsWith("refused") && error.message.includes(first.id) && error.message.includes("Route the form") && error.message.includes(arc.id) && error.message.includes(form.id) && !error.message.includes(checks.id)
        && error.message.includes(`on ${form.id}'s claim`),
    );
    await assert.rejects(
      flight.addIncrement({ arc: other.id, title: "Route both", ...BARE_WORK, capabilities: [form.id], waits: [{ on: checks.id, reason: "after the checks" }] }),
      RangeError,
    );
    assert.deepEqual(await transactions.history(), history, "nothing was written");

    const plans = await work.addCapability({ story: story.id, title: "Plans" });
    const third = await flight.addIncrement({ arc: other.id, title: "Price the plans", ...BARE_WORK, capabilities: [plans.id] });
    const several = await transactions.history();
    await assert.rejects(
      flight.addIncrement({ arc: other.id, title: "Route all three", ...BARE_WORK, capabilities: [plans.id, checks.id, form.id] }),
      (error: unknown) => error instanceof RangeError && [first.id, "Route the form", arc.id, third.id, "Price the plans", other.id].every((part) => error.message.includes(part))
        && error.message.includes(`${form.id}'s claim`) && error.message.includes(`${plans.id}'s claim`) && !error.message.includes(checks.id),
    );
    await assert.rejects(
      flight.addIncrement({ arc: other.id, title: "After the form", ...BARE_WORK, capabilities: [plans.id, form.id], waits: [{ on: first.id, reason: "after the form" }] }),
      (error: unknown) => error instanceof RangeError && error.message.includes(third.id) && !error.message.includes(first.id),
    );
    assert.deepEqual(await transactions.history(), several, "nothing was written");
    await flight.closeIncrement(third.id, { note: "Not needed", disposition: "withdrawn" });

    const split = await flight.addIncrement({ arc: other.id, title: "The form's split-off", ...BARE_WORK, capabilities: [form.id], waits: [{ on: form.id, reason: "its claim is held" }] });
    assert.deepEqual(split.fields.waits, [{ on: form.id, reason: "its claim is held" }]);
    await flight.closeIncrement(split.id, { note: "Folded into the first", disposition: "withdrawn" });

    const next = await flight.addIncrement({ arc: arc.id, title: "Then the form's checks", ...BARE_WORK, capabilities: [form.id], waits: [{ on: first.id, reason: "after the form" }] });
    assert.equal(next.fields.status, "proposal");
    const chained = await flight.addIncrement({ arc: arc.id, title: "Then the step after", ...BARE_WORK, capabilities: [form.id], waits: [{ on: next.id, reason: "after the checks" }] });
    assert.equal(chained.fields.status, "proposal");
    assert.deepEqual(chained.fields.waits, [{ on: next.id, reason: "after the checks" }]);
    const stray = await flight.addIncrement({ arc: other.id, title: "Stray form work", ...BARE_WORK, capabilities: [form.id], waits: [{ on: form.id, reason: "its claim is held" }] });
    const chain = await transactions.history();
    await assert.rejects(
      flight.addIncrement({ arc: arc.id, title: "Beside the chain", ...BARE_WORK, capabilities: [form.id], waits: [{ on: chained.id, reason: "after the step" }, { on: checks.id, reason: "after the checks" }] }),
      (error: unknown) => error instanceof RangeError && error.message.startsWith("refused") && error.message.includes(stray.id) && !error.message.includes(first.id) && !error.message.includes(next.id) && !error.message.includes(chained.id),
    );
    assert.deepEqual(await transactions.history(), chain, "nothing was written");
    await flight.closeIncrement(chained.id, { note: "Not needed", disposition: "withdrawn" });
    await flight.closeIncrement(stray.id, { note: "Not needed", disposition: "withdrawn" });
    await flight.addIncrement({ arc: other.id, title: "Done before", ...BARE_WORK, capabilities: [form.id], outcome: { pr: "#3", disposition: "landed" } });
    await flight.closeIncrement(first.id, { pr: "#4", disposition: "landed" });
    await flight.closeIncrement(next.id, { pr: "#5", disposition: "landed" });
    assert.equal((await flight.addIncrement({ arc: other.id, title: "Route the form", ...BARE_WORK, capabilities: [form.id] })).fields.status, "proposal");
  }));

  test("10.35 the refusal of a capability two open increments list names each shared capability's claim once, and names --waits-on and waits_on as where that wait goes", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ story: story.id, title: "Form" });
    const plans = await work.addCapability({ story: story.id, title: "Plans" });
    const arc = await flight.createArc(ARC);
    const onClaims = [{ on: form.id, reason: "its claim is held" }, { on: plans.id, reason: "its claim is held" }];
    await flight.addIncrement({ arc: arc.id, title: "Route the form", ...BARE_WORK, capabilities: [form.id, plans.id] });
    await flight.addIncrement({ arc: arc.id, title: "Price the form", ...BARE_WORK, capabilities: [form.id, plans.id], waits: onClaims });
    const history = await transactions.history();

    const refusal = async (capabilities: string[]): Promise<string> => {
      let message = "";
      await assert.rejects(flight.addIncrement({ arc: arc.id, title: "Route the form again", ...BARE_WORK, capabilities }), (error: unknown) => {
        assert.ok(error instanceof RangeError, String(error));
        message = error.message;
        return message.startsWith("refused");
      });
      return message;
    };
    const times = (message: string, part: string): number => message.split(part).length - 1;

    const one = await refusal([form.id]);
    assert.equal(times(one, `${form.id}'s claim`), 1, one);
    assert.ok(one.includes("--waits-on"), one);
    assert.ok(one.includes("waits_on"), one);

    const both = await refusal([form.id, plans.id]);
    assert.equal(times(both, `${form.id}'s claim`), 1, both);
    assert.equal(times(both, `${plans.id}'s claim`), 1, both);
    assert.ok(both.includes("--waits-on"), both);
    assert.ok(both.includes("waits_on"), both);
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("10.36 an increment is made to wait for the owner or an outside event with a note, one per releaser, the latest replacing it: an event wait needs a check-back day not before today, an owner wait takes none, and a closed increment waits for nothing; a refused wait is not written", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const arc = await flight.createArc({ title: "Installer", ...BARE_ARC });
    const install = await flight.addIncrement({ arc: arc.id, title: "Real install", ...BARE_WORK });
    const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const before = await transactions.history();
    await assert.rejects(flight.addWaitFor(install.id, { releaser: "event", note: "the next failed-checks removal" }), /check-back day/, "no event wait without a day");
    await assert.rejects(flight.addWaitFor(install.id, { releaser: "owner", note: "run it", checkBack: day(1), why: "proved on hardware" }), /owner/, "an owner wait takes no day");
    await assert.rejects(flight.addWaitFor(install.id, { releaser: "event", note: "it happens", checkBack: day(-1) }), /before today/);
    assert.deepEqual(await transactions.history(), before, "nothing written");

    await flight.addWaitFor(install.id, { releaser: "owner", note: "power on the old laptop", why: "the installer is proved on real hardware" });
    await flight.addWaitFor(install.id, { releaser: "owner", note: "run the NSIS install on the old laptop", why: "the installer is proved on real hardware" });
    await flight.addWaitFor(install.id, { releaser: "event", note: "the next release build", checkBack: day(1) });
    assert.deepEqual((await flight.waitsFor(install.id)).map(({ releaser, note }) => ({ releaser, note })), [
      { releaser: "owner", note: "run the NSIS install on the old laptop" },
      { releaser: "event", note: "the next release build" },
    ], "one note per releaser, the latest");
    await flight.removeWaitFor(install.id, "owner");
    assert.deepEqual((await flight.waitsFor(install.id)).map(({ releaser }) => releaser), ["event"], "cleared for one releaser, the other kept");

    await flight.closeIncrement(install.id, { pr: "#3", disposition: "landed" });
    const closed = await transactions.history();
    await assert.rejects(flight.addWaitFor(install.id, { releaser: "owner", note: "run it", why: "proved on hardware" }), /closed/, "a closed increment waits for nothing");
    assert.deepEqual(await transactions.history(), closed, "nothing written");
  }));

  test("10.37 an owner wait needs a why and may carry a rank, 1 first; each write stamps the instant it was read again (a stamp holding only a day still reads), and writing it again keeps the note, why and rank not given; an event wait takes neither", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc({ title: "Security", ...BARE_ARC });
    const rotate = await flight.addIncrement({ arc: arc.id, title: "Rotate the token", ...BARE_WORK });
    const today = new Date().toISOString().slice(0, 10);
    const before = await transactions.history();
    await assert.rejects(flight.addWaitFor(rotate.id, { releaser: "owner", note: "rotate the GitHub token" }), /needs a why/, "no owner wait without a why");
    await assert.rejects(flight.addWaitFor(rotate.id, { releaser: "owner", note: "rotate it", why: "  " }), /needs a why/, "a blank why is none");
    await assert.rejects(flight.addWaitFor(rotate.id, { releaser: "owner", note: "rotate it", why: "a leak", rank: 0 }), /whole number/);
    await assert.rejects(flight.addWaitFor(rotate.id, { releaser: "owner", note: "rotate it", why: "a leak", rank: 1.5 }), /whole number/);
    await assert.rejects(flight.addWaitFor(rotate.id, { releaser: "event", note: "it lands", checkBack: today, why: "a leak" }), /only an owner wait/);
    await assert.rejects(flight.addWaitFor(rotate.id, { releaser: "event", note: "it lands", checkBack: today, rank: 2 }), /only an owner wait/);
    await assert.rejects(flight.addWaitFor(rotate.id, { releaser: "owner", why: "a leak" }), /needs a note/, "a first owner wait needs its note");
    await assert.rejects(flight.addIncrement({ arc: arc.id, title: "Born waiting", ...BARE_WORK, waitsFor: [{ releaser: "owner", note: "sign in" }] }), /needs a why/, "nor is one born without it");
    assert.deepEqual(await transactions.history(), before, "nothing written");

    const first = new Date().toISOString();
    await flight.addWaitFor(rotate.id, { releaser: "owner", note: "rotate the GitHub token", why: "a leaked token can push as you", rank: 2 });
    const stored = async () => ((await records.get(rotate.id))?.fields as { waitsFor?: unknown } | undefined)?.waitsFor;
    const stampOf = async (): Promise<unknown> => ((await stored()) as { reviewed?: unknown }[] | undefined)?.[0]?.reviewed;
    const stamped = { releaser: "owner" as const, note: "rotate the GitHub token", why: "a leaked token can push as you", rank: 2, reviewed: readAt(await stampOf(), first) };
    assert.deepEqual(await stored(), [stamped]);
    assert.deepEqual((await flight.holds()).waitsFor?.[rotate.id], [{ ...stamped, holds: true }]);

    for (const old of ["2026-01-01", "2026-01-01T09:30:00.000Z"]) {
      await records.edit(rotate.id, { waitsFor: [{ ...stamped, reviewed: old }] }, { read: { waitsFor: await stored() } });
      assert.deepEqual(await flight.waitsFor(rotate.id), [{ ...stamped, reviewed: old, holds: true }], `a stamp of ${old} validates and reads`);
    }
    await assert.rejects(records.edit(rotate.id, { waitsFor: [{ ...stamped, reviewed: "2026-01-01 at noon" }] }, { read: { waitsFor: await stored() } }), SchemaError, "a stamp is a day or an instant");

    await records.edit(rotate.id, { waitsFor: [{ ...stamped, reviewed: "2026-01-01" }] }, { read: { waitsFor: await stored() } });
    const reranking = new Date().toISOString();
    await flight.addWaitFor(rotate.id, { releaser: "owner", rank: 1 });
    assert.deepEqual(await stored(), [{ ...stamped, rank: 1, reviewed: readAt(await stampOf(), reranking) }], "re-ranked: the note and why kept, read again now");
    await records.edit(rotate.id, { waitsFor: [{ ...stamped, rank: 1, reviewed: "2026-01-01T09:30:00.000Z" }] }, { read: { waitsFor: await stored() } });
    const rereading = new Date().toISOString();
    await flight.addWaitFor(rotate.id, { releaser: "owner" });
    assert.deepEqual(await stored(), [{ ...stamped, rank: 1, reviewed: readAt(await stampOf(), rereading) }], "written again with nothing new, it is only read again");

    const birth = new Date().toISOString();
    const born = await flight.addIncrement({ arc: arc.id, title: "Sign in", ...BARE_WORK, waitsFor: [{ releaser: "owner", note: "sign in", why: "the box reads mail", rank: 3 }] });
    assert.deepEqual(born.fields.waitsFor, [{ releaser: "owner", note: "sign in", why: "the box reads mail", rank: 3, reviewed: readAt(born.fields.waitsFor?.[0]?.reviewed, birth) }]);
  }));

  test("10.38 clearing an increment's event wait as a pull request it was handed over with merges stamps that pull request on its owner wait in the same write; writing the owner wait again drops it, and only an owner wait carries one", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc({ title: "Hand-overs", ...BARE_ARC });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const ship = await flight.addIncrement({ arc: arc.id, title: "Ship in two pull requests", ...BARE_WORK });
    const writing = new Date().toISOString();
    await flight.addWaitFor(ship.id, { releaser: "owner", note: "turn the setting on", why: "the second pull request needs it" });
    const owner = { releaser: "owner" as const, note: "turn the setting on", why: "the second pull request needs it", reviewed: readAt((await flight.waitsFor(ship.id))[0]?.reviewed, writing) };
    await flight.addWaitFor(ship.id, { releaser: "event", note: "PR #173 lands", checkBack: tomorrow });
    const before = (await transactions.history()).length;
    await flight.removeWaitFor(ship.id, "event", undefined, { merged: 173 });
    assert.equal((await transactions.history()).length, before + 1, "one write");
    const stored = async () => ((await records.get(ship.id))?.fields as { waitsFor?: unknown } | undefined)?.waitsFor;
    assert.deepEqual(await stored(), [{ ...owner, merged: 173 }], "the event wait cleared, the merge stamped on the owner wait");
    assert.deepEqual((await flight.holds()).waitsFor?.[ship.id], [{ ...owner, merged: 173, holds: true }]);

    const rereading = new Date().toISOString();
    await flight.addWaitFor(ship.id, { releaser: "owner" });
    assert.deepEqual(await stored(), [{ ...owner, reviewed: readAt((await flight.waitsFor(ship.id))[0]?.reviewed, rereading) }], "read again, the merge is dropped");

    const alone = await flight.addIncrement({ arc: arc.id, title: "Only an event", ...BARE_WORK });
    await flight.addWaitFor(alone.id, { releaser: "event", note: "PR #174 lands", checkBack: tomorrow });
    await flight.removeWaitFor(alone.id, "event", undefined, { merged: 174 });
    assert.equal(((await records.get(alone.id))?.fields as { waitsFor?: unknown } | undefined)?.waitsFor, undefined, "with no owner wait, nothing is stamped");
    await assert.rejects(records.edit(alone.id, { waitsFor: [{ releaser: "event", note: "it lands", checkBack: tomorrow, merged: 1 }] } as never), /only an owner wait/);
  }));

  test("10.39 settling a question takes it off every increment's heldOn in the same step, keeping their other holds, and returns the open increments it released, by id and title, one held on it just before among them", () => withLibrary(backend, async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const question = await flight.raiseQuestion({ arc: arc.id, ...ASK });
    const other = await flight.raiseQuestion({ arc: arc.id, ...ASK });
    const open = await flight.addIncrement({ arc: arc.id, ...WORK, title: "Welcome email", heldOn: [question.id] });
    const both = await flight.addIncrement({ arc: arc.id, ...WORK, title: "Receipt email", heldOn: [question.id, other.id] });
    const closed = await flight.addIncrement({ arc: arc.id, ...WORK, heldOn: [question.id] });
    await flight.closeIncrement(closed.id, { disposition: "withdrawn", note: "overtaken" });
    const reheld = await flight.addIncrement({ arc: arc.id, ...WORK, title: "Invoice email" });
    await flight.editIncrement(reheld.id, { heldOn: [question.id] });
    await flight.addIncrement({ arc: arc.id, ...WORK, title: "Free" });
    const settled = await flight.settleQuestion(question.id, { answer: "Mailgun" });
    const byId = (one: { id: string }, other: { id: string }): number => one.id.localeCompare(other.id);
    assert.deepEqual(settled?.released.toSorted(byId), [
      { id: open.id, title: "Welcome email" },
      { id: both.id, title: "Receipt email" },
      { id: reheld.id, title: "Invoice email" },
    ].sort(byId));
    assert.deepEqual(await flight.heldOnQuestion(open.id), [], "settling released it");
    const heldOn = async (id: string): Promise<unknown> => ((await records.get(id))?.fields as { heldOn?: unknown } | undefined)?.heldOn;
    assert.equal(await heldOn(open.id), undefined, "its heldOn no longer names the settled question");
    assert.deepEqual(await heldOn(both.id), [other.id], "its other holds stay");
  }));

  test("10.33 a wait on an arc is cleared when the prep's retirement of its last open question closes it", () => withLibrary(backend, async ({ flight, records }) => {
    const launch = await flight.createArc({ title: "Launch", ...BARE_ARC });
    const copy = await flight.createArc({ title: "Copy", ...BARE_ARC });
    await flight.addWait(launch.id, copy.id, "needs the words");
    const question = await flight.raiseQuestion({ arc: copy.id, ...ASK });
    await flight.addIncrement({ arc: copy.id, title: "Draft", outcome: { pr: "#1", disposition: "landed" }, ...BARE_WORK });
    const rule = await new Knowledge(records).recordDecision({ status: "accepted", title: "Write it plainly", text: "Plain words.", authority: { basis: "owner-directed", ownerSaid: "Plain words", scribedBy: "owner", at: "2026-12-01T09:00:00.000Z" } });
    const waiting = async (): Promise<string[] | undefined> => ((await records.get(launch.id))?.fields as { waits?: { on: string }[] }).waits?.map(({ on }) => on);
    assert.deepEqual(await waiting(), [copy.id], "the open question keeps the arc open");

    await flight.retireQuestionByRule(question.id, { rule: rule.id, why: "The rule names the tone" });
    assert.deepEqual(await waiting(), undefined);
  }));

  test("10.40 retiring a question releases every increment held on it, open or closed, and retires it in one step", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const arc = await flight.createArc(ARC);
    const question = await flight.raiseQuestion({ arc: arc.id, ...ASK });
    const other = await flight.raiseQuestion({ arc: arc.id, ...ASK });
    const open = await flight.addIncrement({ arc: arc.id, ...WORK, heldOn: [question.id, other.id] });
    const closed = await flight.addIncrement({ arc: arc.id, ...WORK, heldOn: [question.id] });
    await flight.closeIncrement(closed.id, { disposition: "withdrawn", note: "overtaken" });
    const free = await flight.addIncrement({ arc: arc.id, ...WORK });

    assert.deepEqual((await flight.retireQuestion(question.id, "no longer asked"))?.sort(), [open.id, closed.id].sort());
    assert.equal(await records.get(question.id), null);
    const heldOn = async (id: string): Promise<unknown> => ((await records.get(id))?.fields as { heldOn?: unknown } | undefined)?.heldOn;
    assert.deepEqual(await heldOn(open.id), [other.id], "its other holds stay");
    assert.equal(await heldOn(closed.id), undefined);
    assert.equal(await heldOn(free.id), undefined);

    const history = await transactions.history();
    assert.equal(await flight.retireQuestion(question.id, "again"), null, "a retired question is not live");
    assert.equal(await flight.retireQuestion(open.id, "not a question"), null);
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("10.44 a failing verified verdict on a contract releases each open increment whose event wait is about it (one that links the contract or lists its capability): its event wait is cleared and the verdict written at the top of its body, in one write; a passing or not-checked verdict, an owner wait and an increment about other work are left as they were; a second identical failing verdict releases an increment made to wait again while adding no health-history row", () => withLibrary(backend, async ({ work, flight, health, records, transactions }) => {
    const story = await work.addStory({ title: "Map" });
    const [render, other] = await Promise.all(["Story node render", "Other"].map((title) => work.addCapability({ title, story: story.id })));
    const lag = await work.addContract({ title: "3.49 · A fresh start opens within its bound", capability: render!.id });
    const elsewhere = await work.addContract({ title: "3.1 · Something else", capability: other!.id });
    const arc = await flight.createArc(ARC);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const event = { releaser: "event" as const, note: "the first lag run on a main holding PR #580", checkBack: tomorrow };
    const owner = { releaser: "owner" as const, note: "sign in", why: "the run reads mail" };
    const linked = await flight.addIncrement({ arc: arc.id, title: "Re-measure 3.49", ...BARE_WORK, links: [lag.id], waitsFor: [event] });
    const parking = new Date().toISOString();
    const listed = await flight.addIncrement({ arc: arc.id, title: "Fix the render", ...BARE_WORK, capabilities: [render!.id], waitsFor: [event, owner] });
    const unrelated = await flight.addIncrement({ arc: arc.id, title: "Other work", ...BARE_WORK, capabilities: [other!.id], links: [elsewhere.id], waitsFor: [event] });
    const ownerOnly = await flight.addIncrement({ arc: arc.id, title: "Waits for the owner", ...BARE_WORK, links: [lag.id], waitsFor: [owner] });
    const fields = async (id: string) => (await records.get(id))?.fields as { body: string; waitsFor?: unknown };
    const stamp = readAt(((await fields(listed.id)).waitsFor as { reviewed?: unknown }[] | undefined)?.[1]?.reviewed, parking);

    let history = await transactions.history();
    await health.recordVerified(lag.id, "passing", { by: "lag run 250" });
    await health.recordVerified(lag.id, "not-checked", { by: "lag run 251", skip: "other" });
    assert.equal((await transactions.history()).length, history.length + 2, "a passing or not-checked verdict writes only itself");

    history = await transactions.history();
    await health.recordVerified(lag.id, "failing", { by: "lag run 253", note: "open-app-fresh slower since c64225e5" });
    const written = (await transactions.history()).slice(history.length);
    assert.equal(written.filter((change) => change.recordId === linked.id).length, 1, "the linked increment is released in one write");
    assert.equal(written.filter((change) => change.recordId === listed.id).length, 1, "the increment listing its capability is released in one write");

    assert.equal((await fields(linked.id)).waitsFor, undefined, "its event wait is cleared");
    assert.deepEqual((await fields(listed.id)).waitsFor, [{ ...owner, reviewed: stamp }], "its owner wait stays");
    for (const id of [linked.id, listed.id]) {
      const { body } = await fields(id);
      assert.ok(body.endsWith(BARE_WORK.body), "the body it had is kept");
      const verdict = body.slice(0, body.length - BARE_WORK.body.length);
      for (const said of ["failing", "3.49 · A fresh start opens within its bound", "lag run 253", "open-app-fresh slower since c64225e5", event.note]) assert.ok(verdict.includes(said), `the verdict written on it says ${said}`);
    }
    assert.deepEqual((await flight.holds()).waitsFor?.[linked.id] ?? [], [], "nothing holds it now");

    assert.deepEqual((await fields(unrelated.id)).waitsFor, [event], "an increment about other work keeps its wait");
    assert.equal((await fields(unrelated.id)).body, BARE_WORK.body);
    assert.equal((await fields(ownerOnly.id)).body, BARE_WORK.body, "an owner wait is not released by a verdict");

    history = await transactions.history();
    await health.recordVerified(lag.id, "failing", { by: "lag run 254" });
    assert.equal((await transactions.history()).length, history.length, "a released increment is not written again, and a repeated failing verdict adds no history row");

    const rows = (await health.healthHistory(lag.id)).length;
    await flight.addWaitFor(linked.id, event);
    await health.recordVerified(lag.id, "failing", { by: "lag run 255", note: "open-app-fresh still slower" });
    assert.equal(await health.healthHistory(lag.id).then((entries) => entries.length), rows, "a second identical failing verdict adds no health-history row");
    assert.equal((await fields(linked.id)).waitsFor, undefined, "yet it releases the increment made to wait again");
    assert.ok((await fields(linked.id)).body.includes("lag run 255"), "with the repeat's verdict written on its body");
  }));

  test("10.45 a failing verdict told later, as of its place in history, releases only an increment whose event wait stood unchanged from that place to now: one made to wait, or made to wait again, after it keeps its wait", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const story = await work.addStory({ title: "Map" });
    const render = await work.addCapability({ title: "Story node render", story: story.id });
    const lag = await work.addContract({ title: "3.49 · A fresh start opens within its bound", capability: render.id });
    const arc = await flight.createArc(ARC);
    const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
    const event = { releaser: "event" as const, note: "the next lag run", checkBack: day(1) };
    const stood = await flight.addIncrement({ arc: arc.id, title: "Re-measure 3.49", ...BARE_WORK, links: [lag.id], waitsFor: [event] });
    const rewaited = await flight.addIncrement({ arc: arc.id, title: "Fix the render", ...BARE_WORK, capabilities: [render.id], waitsFor: [event] });
    const asOf = (await transactions.history()).at(-1)!.seq;
    await flight.addWaitFor(rewaited.id, { ...event, note: "the run after PR #600", checkBack: day(2) });
    const later = await flight.addIncrement({ arc: arc.id, title: "Re-check 3.49", ...BARE_WORK, links: [lag.id], waitsFor: [event] });

    const released = await flight.releaseOnVerdict(lag.id, render.id, "VERDICT: 3.49 verified failing.", {}, asOf);
    assert.deepEqual(released, [stood.id], "only the wait that stood since the verdict is released");
    assert.equal(((await records.get(stood.id))?.fields as { waitsFor?: unknown[] }).waitsFor, undefined);
    for (const kept of [rewaited, later]) assert.equal(((await records.get(kept.id))?.fields as { waitsFor?: unknown[] }).waitsFor?.length, 1, `${kept.fields.title} keeps its wait`);
  }));

  test("10.70 a failing live reading that gives the time of the latest failure it counted releases no increment whose event wait was set after that time: the wait and the body stay as they were, while one whose wait was set before it, or a reading giving no time, releases as 10.44 says", () => withLibrary(backend, async ({ work, flight, health, records }) => {
    const story = await work.addStory({ title: "Map" });
    const render = await work.addCapability({ title: "Story node render", story: story.id });
    const lag = await work.addContract({ title: "3.49 · A fresh start opens within its bound", capability: render.id, proof: OBSERVED });
    const arc = await flight.createArc(ARC);
    const day = (ahead: number) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);
    const event = { releaser: "event" as const, note: "the next lag run", checkBack: day(1) };
    const tick = async () => { const now = Date.now(); await waitUntil(() => Date.now() > now, 5_000, "the clock to move on"); };
    const fields = async (id: string) => (await records.get(id))?.fields as { body: string; waitsFor?: unknown[] };
    const before = await flight.addIncrement({ arc: arc.id, title: "Re-measure 3.49", ...BARE_WORK, links: [lag.id], waitsFor: [event] });
    await tick();
    const failedLast = new Date().toISOString();
    await tick();
    const after = await flight.addIncrement({ arc: arc.id, title: "Re-check 3.49", ...BARE_WORK, capabilities: [render.id], waitsFor: [event] });
    const rewaited = await flight.addIncrement({ arc: arc.id, title: "Fix the render", ...BARE_WORK, links: [lag.id], waitsFor: [{ ...event, note: "the run before the fix" }] });
    await flight.addWaitFor(rewaited.id, { ...event, note: "the run after PR #600", checkBack: day(2) });

    await health.recordObserved(lag.id, "failing", { machine: "mint", evidence: "the box's lines did not reach the laptop", failedLast });
    assert.equal((await fields(before.id)).waitsFor, undefined, "a wait set before the latest failure is released");
    assert.ok((await fields(before.id)).body.includes("the box's lines did not reach the laptop"), "with the verdict written on its body");
    for (const kept of [after, rewaited]) {
      assert.equal((await fields(kept.id)).waitsFor?.length, 1, `${kept.fields.title} keeps its wait`);
      assert.equal((await fields(kept.id)).body, BARE_WORK.body, `${kept.fields.title} keeps its body as it was`);
    }

    await health.recordObserved(lag.id, "failing", { machine: "mint", evidence: "the box's lines still did not reach the laptop" });
    for (const released of [after, rewaited]) {
      assert.equal((await fields(released.id)).waitsFor, undefined, `${released.fields.title} is released by a reading giving no time`);
      assert.ok((await fields(released.id)).body.includes("still did not reach"), "with the verdict written on its body");
    }
  }));

  test("10.70 the time of the latest failure is compared with when the current event wait was set: a wait set at that time or before is released, one set a moment after it is kept, an edit that left the wait as it was does not count as setting it, and a wait changed and then restored counts from the restoring", () => withLibrary(backend, async ({ work, flight, health, records }) => {
    const story = await work.addStory({ title: "Map" });
    const render = await work.addCapability({ title: "Story node render", story: story.id });
    const arc = await flight.createArc(ARC);
    const event = { releaser: "event" as const, note: "the next lag run", checkBack: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10) };
    const fields = async (id: string) => (await records.get(id))?.fields as { body: string; waitsFor?: unknown[] };
    const atOf = async (id: string) => Date.parse((await records.history({ id })).at(-1)!.at);
    const passed = async (time: number) => { await waitUntil(() => Date.now() > time, 5_000, "the clock to pass the last write"); };
    let number = 50;
    const watched = async () => {
      const lag = await work.addContract({ title: `3.${number++} · A fresh start opens within its bound`, capability: render.id, proof: OBSERVED });
      const waiter = await flight.addIncrement({ arc: arc.id, title: `Re-measure ${lag.id}`, ...BARE_WORK, links: [lag.id], waitsFor: [event] });
      return { lag, waiter };
    };
    const read = (lag: { id: string }, failedLast: number) => health.recordObserved(lag.id, "failing", { machine: "mint", evidence: "the box's lines did not reach the laptop", failedLast: new Date(failedLast).toISOString() });
    const released = async (id: string) => (await fields(id)).waitsFor === undefined && (await fields(id)).body.includes("did not reach the laptop");
    const kept = async (id: string) => (await fields(id)).waitsFor?.length === 1 && (await fields(id)).body === BARE_WORK.body;

    const early = await watched();
    await read(early.lag, (await atOf(early.waiter.id)) + 1);
    assert.ok(await released(early.waiter.id), "a wait set before the latest failure is released");

    const exact = await watched();
    await read(exact.lag, await atOf(exact.waiter.id));
    assert.ok(await released(exact.waiter.id), "a wait set at the very time of the latest failure is released: it was not set after it");

    const late = await watched();
    await read(late.lag, (await atOf(late.waiter.id)) - 1);
    assert.ok(await kept(late.waiter.id), "a wait set a moment after the latest failure keeps its wait and its body");

    const edited = await watched();
    const waitSet = await atOf(edited.waiter.id);
    await passed(waitSet);
    await flight.editIncrement(edited.waiter.id, { title: "Re-measure it, renamed" });
    assert.ok((await atOf(edited.waiter.id)) > waitSet, "the edit is a later write");
    await read(edited.lag, waitSet);
    assert.ok(await released(edited.waiter.id), "an edit after the failure that left the wait as it was does not make the wait newer");

    const restored = await watched();
    await passed(await atOf(restored.waiter.id));
    await flight.addWaitFor(restored.waiter.id, { ...event, note: "the run after PR #600" });
    const changed = await atOf(restored.waiter.id);
    await passed(changed);
    await flight.addWaitFor(restored.waiter.id, event);
    assert.ok((await atOf(restored.waiter.id)) > changed, "the wait was restored by a later write");
    await read(restored.lag, changed);
    assert.ok(await kept(restored.waiter.id), "a wait changed and then restored after the latest failure keeps its wait");
  }));
});

test("10.8 work reads stay small as unrelated closed history grows, preserving blockers and the arc log", async (t) => {
  await withCountedProject(async (project, received) => {
    const { work, records, pool } = project;
    const flight = flightOn(project.records, project.work);
    const arc = await flight.createArc(ARC);
    const history = await flight.createArc({ ...ARC, title: "History" });
    const empty = await flight.createArc({ ...ARC, title: "No increments yet" });
    const waiter = await flight.addIncrement({ ...WORK, arc: arc.id });
    const landed = await flight.addIncrement({ ...WORK, arc: history.id, outcome: { disposition: "landed", pr: "#1", note: "kept" } });
    const failed = await flight.addIncrement({ ...WORK, arc: history.id, outcome: { disposition: "failed", note: "failed" } });
    await flight.addWait(waiter.id, landed.id, "landed blocker");
    await flight.addWait(waiter.id, failed.id, "failed blocker");
    await flight.addWait(arc.id, history.id, "closed arc releases");
    await flight.addWait(arc.id, empty.id, "empty arc still holds");
    const logged = await flight.addIncrement({ ...WORK, arc: arc.id, outcome: { disposition: "landed", date: "2026-10-01", pr: "#7", note: "whole log" } });
    const expected = [{ on: failed.id, reason: "failed blocker", forGood: true }, { on: empty.id, reason: "empty arc still holds", forGood: false }];
    const readings = {
      holds: async () => { assert.deepEqual((await flight.holds()).waits[waiter.id], expected); },
      waitHolds: async () => { assert.deepEqual(await flight.waitHolds(waiter.id), expected); },
      arcView: async () => {
        const view = await flight.arcView(arc.id);
        assert.deepEqual(view?.increments.find(({ id }) => id === logged.id), logged, "the closed log keeps every field");
        assert.deepEqual(view?.increments.map(({ id }) => id).sort(), [waiter.id, logged.id].sort());
      },
    };
    const measure = async (read: () => Promise<void>) => { const before = received(); await read(); return received() - before; };
    const small = new Map<string, number>();
    for (const [name, read] of Object.entries(readings)) small.set(name, await measure(read));
    await pool.query(`INSERT INTO record (id, type, version, fields, created_at, updated_at)
      SELECT 'old-' || g, 'increment', 2,
        jsonb_build_object('arc', $1::text, 'status', 'closed', 'title', 'Old work', 'objective', repeat('o', 1000),
          'body', repeat('b', 8000), 'outcome', jsonb_build_object('disposition', 'landed', 'date', '2026-10-01', 'note', repeat('n', 4000))), now(), now()
      FROM generate_series(1, 700) g`, [history.id]);
    await pool.query(`INSERT INTO record (id, type, version, fields, created_at, updated_at)
      SELECT 'old-question-' || g, 'question', 1,
        jsonb_build_object('arc', $1::text, 'lifecycle', 'settled', 'title', 'Answered', 'stakes', 'Old work', 'statement', 'Which?',
          'options', 'A or B', 'answer', 'A', 'settledAt', '2026-10-01T00:00:00Z', 'context', repeat('q', 8000)), now(), now()
      FROM generate_series(1, 100) g`, [history.id]);
    const large = new Map<string, number>();
    for (const [name, read] of Object.entries(readings)) {
      const bytes = await measure(read);
      large.set(name, bytes);
      t.diagnostic(`${name}: few=${small.get(name)} bytes; many=${bytes} bytes`);
    }
    for (const [name, bytes] of large) assert.ok(bytes <= small.get(name)! + 128 * 1024, `${name} grew from ${small.get(name)} to ${bytes} bytes`);
    const question = await flight.raiseQuestion({ arc: history.id, title: "Still needed?", stakes: "Keeps arc open", statement: "Which?", context: "Context", options: "A or B" });
    assert.ok((await flight.waitHolds(waiter.id)).some(({ on }) => on === history.id), "a closed-work arc with an open question holds");
    await flight.settleQuestion(question.id, { answer: "A" });
    await flight.addWait(arc.id, history.id, "closed arc releases");
    await flight.parkArc(history.id);
    assert.ok((await flight.waitHolds(waiter.id)).some(({ on }) => on === history.id), "a parked arc holds");
    await flight.unparkArc(history.id);
    await records.retire(failed.id, "removed");
    assert.deepEqual(await flight.waitHolds(waiter.id), expected, "a missing blocker still holds for good");
  });
});
