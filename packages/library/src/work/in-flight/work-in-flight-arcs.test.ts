import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { MissingReferenceError, SchemaError } from "../../records/index.js";
import type { ArcView } from "../index.js";
import { ARC, ASK, BACKENDS, createInOrder, laterThan, WORK } from "./testing/work-in-flight.js";
import { withLibrary } from "./testing/with-library.js";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("10.3 an arc reads closed exactly when none of its increments is open, active otherwise or with none, and parked until unparked", () => withLibrary(backend, async ({ work, flight, records }) => {
    const arc = await flight.createArc(ARC);
    const state = async (): Promise<string | undefined> => (await flight.arcView(arc.id))?.state;
    assert.equal(await state(), "active", "no increments yet");

    const first = await flight.addIncrement({ arc: arc.id, ...WORK });
    assert.equal(await state(), "active");
    await flight.closeIncrement(first.id, { pr: "#1", disposition: "landed" });
    assert.equal(await state(), "closed", "its last increment closed");

    const second = await flight.addIncrement({ arc: arc.id, ...WORK });
    assert.equal(await state(), "active", "work parked on it reopens it");
    await flight.closeIncrement(second.id, { note: "Tried and dropped", disposition: "failed" });
    assert.equal(await state(), "closed", "a failed close is a close");
    assert.equal(Object.hasOwn((await records.get(arc.id))!.fields, "state"), false, "closed and active are worked out, never stored");

    await flight.parkArc(arc.id);
    assert.equal(await state(), "parked");
    await flight.addIncrement({ arc: arc.id, ...WORK });
    assert.equal(await state(), "parked", "parked until unparked, whatever its work");
    await flight.unparkArc(arc.id);
    assert.equal(await state(), "active");
    assert.equal(await flight.arcView("arc_000000000000"), null);
  }));

  test("10.6 an arc parked until a day reads parked before that day (UTC midnight) and as if unparked from it on, worked out on read with no write in between", () => withLibrary(backend, async ({ work, flight }) => {
    const arc = await flight.createArc(ARC);
    await flight.parkArc(arc.id, { until: "2026-10-07" });
    const at = async (instant: string) => (await flight.arcView(arc.id, new Date(instant)))?.state;
    assert.equal(await at("2026-10-06T23:59:59Z"), "parked", "before the day");
    assert.equal(await at("2026-10-07T00:00:00Z"), "active", "from the day on, with no write in between");
    assert.equal((await flight.arcView(arc.id))?.arc.fields.parkedUntil, "2026-10-07");

    await flight.parkArc(arc.id);
    assert.equal(await at("2030-01-01T00:00:00Z"), "parked", "a plain park holds until unparked");
    await flight.parkArc(arc.id, { until: "2026-10-07" });
    await flight.unparkArc(arc.id);
    assert.equal(await at("2026-10-01T00:00:00Z"), "active", "unpark clears the day");
    await assert.rejects(flight.parkArc(arc.id, { until: "next week" }));
  }));

  test("10.10 an arc whose every open increment waits only on a dated event, or on its own work so held, reads parked until the earliest check-back day, worked out on read; free work, an owner wait or an open question keeps it active", () => withLibrary(backend, async ({ work, flight }) => {
    const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const arc = await flight.createArc(ARC);
    const view = async (instant?: string) => flight.arcView(arc.id, instant === undefined ? undefined : new Date(instant));
    const later = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.addWaitFor(later.id, { releaser: "event", note: "the rollback week ends", checkBack: day(9) });
    const sooner = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.addWaitFor(sooner.id, { releaser: "event", note: "deletion finishes", checkBack: day(4) });
    const after = await flight.addIncrement({ arc: arc.id, ...WORK });
    await flight.addWait(after.id, sooner.id, "needs the deletion confirmed");
    assert.equal((await view())?.state, "parked", "every open increment waits on a date, directly or through its own arc's work");
    assert.equal((await view())?.wakes, day(4), "it wakes on the earliest check-back day");
    assert.equal((await view())?.arc.fields.parked, undefined, "nothing is stored");
    assert.equal((await view(`${day(4)}T00:00:00Z`))?.state, "active", "from that day it is active again, with no write in between");

    const free = await flight.addIncrement({ arc: arc.id, ...WORK });
    assert.equal((await view())?.state, "active", "free work keeps it on the active board");
    await flight.closeIncrement(free.id, { note: "Not needed", disposition: "withdrawn" });
    assert.equal((await view())?.state, "parked");

    await flight.addWaitFor(later.id, { releaser: "owner", note: "sign in on the staging build", why: "it unblocks the work" });
    assert.equal((await view())?.state, "active", "an owner wait keeps it active");
    await flight.removeWaitFor(later.id, "owner");
    await flight.advanceIncrement(sooner.id, "active");
    assert.equal((await view())?.state, "active", "claimed work keeps it active");
    await flight.returnIncrement(sooner.id);
    assert.equal((await view())?.state, "parked");

    await flight.raiseQuestion({ arc: arc.id, title: "Archive?", stakes: "Deletes data", statement: "Which?", context: "None", options: "A or B" });
    assert.equal((await view())?.state, "active", "an open question keeps it active");
  }));

  test("10.18 a capability is parked when open increments name it and every one sits on a parked arc and asks nothing of the owner, with those arcs; an open increment on an active arc, an owner wait or an open held-on question leaves it out", () => withLibrary(backend, async ({ work, flight }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const [form, mail, lone] = await Promise.all(["Email form", "Mail", "Lone"].map((title) => work.addCapability({ title, story: story.id })));
    const shelved = await flight.createArc({ ...ARC, title: "Shelved" });
    const later = await flight.createArc({ ...ARC, title: "Later" });
    const live = await flight.createArc({ ...ARC, title: "Live" });
    await flight.parkArc(shelved.id);
    await flight.addIncrement({ arc: shelved.id, ...WORK, capabilities: [form!.id, mail!.id] });
    const dated = await flight.addIncrement({ arc: later.id, ...WORK });
    await flight.editIncrement(dated.id, { capabilities: [form!.id] });
    await flight.addWaitFor(dated.id, { releaser: "event", note: "deletion finishes", checkBack: new Date(Date.now() + 4 * 86_400_000).toISOString().slice(0, 10) });
    const parked = async () => Object.fromEntries([...(await flight.parkedCapabilities()).entries()].map(([id, arcs]) => [id, arcs.map(({ title }) => title).sort()]));
    assert.deepEqual(await parked(), { [form!.id]: ["Later", "Shelved"], [mail!.id]: ["Shelved"] }, "parked by the owner, or asleep on a dated event; one no open increment names is not parked");
    assert.deepEqual(Object.fromEntries([...(await flight.parked())].map(([id, work]) => [id, { parkedOn: work.parkedOn?.map(({ arc, title }) => ({ arc, title })).sort((a, b) => a.title.localeCompare(b.title)) }])), {
      [form!.id]: { parkedOn: [{ arc: later.id, title: "Later" }, { arc: shelved.id, title: "Shelved" }] },
      [mail!.id]: { parkedOn: [{ arc: shelved.id, title: "Shelved" }] },
    }, "the health reactions adapter carries each parked capability's arcs in PartWork");

    const now = await flight.addIncrement({ arc: live.id, ...WORK });
    await flight.editIncrement(now.id, { capabilities: [mail!.id] });
    assert.deepEqual(Object.keys(await parked()), [form!.id], "an open increment on an active arc keeps it out");
    await flight.closeIncrement(now.id, { note: "Not needed", disposition: "withdrawn" });
    assert.deepEqual(Object.keys(await parked()).sort(), [form!.id, mail!.id].sort(), "a closed one names nothing");

    await flight.addWaitFor(dated.id, { releaser: "owner", note: "sign in on the staging build", why: "it unblocks the work" });
    assert.deepEqual(Object.keys(await parked()), [mail!.id], "an owner wait keeps it out");
    await flight.removeWaitFor(dated.id, "owner");
    const shelf = (await flight.arcView(shelved.id))!.increments[0]!;
    const question = await flight.raiseQuestion({ arc: live.id, title: "Archive?", stakes: "Deletes data", statement: "Which?", context: "None", options: "A or B" });
    await flight.editIncrement(shelf.id, { heldOn: [question.id] });
    assert.deepEqual(Object.keys(await parked()), [], "an open held-on question keeps both out");
    await flight.settleQuestion(question.id, { answer: "A" });
    assert.deepEqual(Object.keys(await parked()).sort(), [form!.id, mail!.id].sort(), "once settled it asks nothing");
    assert.equal(lone!.id in (await parked()), false);
  }));

  test("7.8 arcViews() answers every live arc's view as arcView does, in a bounded number of reads whatever the number of arcs", () => withLibrary(backend, async ({ work, flight, records }) => {
    const arcs = [];
    for (let i = 0; i < 4; i++) {
      const arc = await flight.createArc(ARC);
      arcs.push(arc);
      await flight.addIncrement({ arc: arc.id, ...WORK });
    }
    await flight.parkArc(arcs[1]!.id);
    await flight.raiseQuestion({ arc: arcs[2]!.id, title: "Copy?", stakes: "Blocks the form", statement: "Which words?", context: "None yet", options: "Short or long" });
    await records.retire(arcs[3]!.id, "withdrawn");
    const at = new Date();
    const one = await Promise.all(arcs.map(({ id }) => flight.arcView(id, at)));

    let reads = 0;
    for (const method of ["get", "list"] as const) {
      const real = records[method].bind(records) as (...args: unknown[]) => Promise<unknown>;
      (records as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => { reads += 1; return real(...args); };
    }
    const views = await flight.arcViews(at);
    const byId = (list: readonly ArcView[]): ArcView[] => [...list].sort((a, b) => a.arc.id.localeCompare(b.arc.id));
    assert.deepEqual(byId(views), byId(one.filter((view) => view !== null)), "the same views, retired arcs left out");
    assert.ok(reads <= 3, `${reads} reads for ${arcs.length} arcs`);
  }));

  test("10.22 the board's arcs: live arcs whole plus closed arcs whose closing day falls in a window, and closed arcs alone by a window, each with its closing day and only the increment fields the board draws", () => withLibrary(backend, async ({ work, flight, records }) => {
    const closedOn = async (...days: string[]) => {
      const arc = await flight.createArc(ARC);
      for (const date of days) {
        const increment = await flight.addIncrement({ arc: arc.id, ...WORK });
        await flight.closeIncrement(increment.id, { pr: "#1", disposition: "landed", date });
      }
      return arc.id;
    };
    const active = await flight.createArc(ARC);
    const cited = await work.addStory({ title: "Visitor can sign up" });
    await flight.addIncrement({ arc: active.id, ...WORK, machine: "laptop", links: [cited.id] });
    const parked = await flight.createArc(ARC);
    await flight.parkArc(parked.id, { until: "2999-01-01" });
    const old = await closedOn("2026-10-01");
    const yesterday = await closedOn("2026-10-02", "2026-10-18");
    const today = await closedOn("2026-10-19");
    const at = new Date("2026-10-19T12:00:00Z");

    let reads = 0;
    for (const method of ["get", "list", "select"] as const) {
      const real = records[method].bind(records) as (...args: unknown[]) => Promise<unknown>;
      (records as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => { reads += 1; return real(...args); };
    }
    const board = await flight.boardArcs({ from: "2026-10-18", to: "2026-10-20" }, at);
    assert.ok(reads <= 6, `${reads} reads`);
    const byId = new Map(board.map((view) => [view.arc.id, view]));
    assert.deepEqual([...byId.keys()].sort(), [active.id, parked.id, yesterday, today].sort(), "live arcs, and those closed in the window by their last close");
    assert.deepEqual([active.id, parked.id, yesterday, today].map((id) => byId.get(id)!.state), ["active", "parked", "closed", "closed"]);
    assert.deepEqual([active.id, parked.id, yesterday, today].map((id) => byId.get(id)!.closed), [undefined, undefined, "2026-10-18", "2026-10-19"], "a closed arc's closing day is its latest outcome day");
    assert.equal(byId.get(parked.id)!.wakes, "2999-01-01", "a dated park keeps its wake day");
    const increment = byId.get(active.id)!.increments[0]!;
    assert.equal(increment.fields.title, WORK.title);
    assert.equal(increment.fields.objective, WORK.objective);
    assert.equal(increment.fields.machine, "laptop", "the machine it is tagged to, which its ready chip names");
    assert.deepEqual(increment.fields.links, [cited.id], "what it cites, whose edge contracts ring their gates on the map");
    assert.equal("body" in increment.fields, false, "no increment's planning body is read");

    const week = await flight.closedArcs({ from: "2026-10-01", to: "2026-10-19" }, at);
    assert.deepEqual(week.map(({ arc }) => arc.id).sort(), [old, yesterday].sort(), "only closed arcs, the window's end left out");
    assert.deepEqual(week.find(({ arc }) => arc.id === yesterday)!.increments.map(({ fields }) => fields.outcome?.date).sort(), ["2026-10-02", "2026-10-18"], "a closed arc carries every increment it closed with");
  }));

  test("10.43 a work survey reads every live arc's state as arcViews does, its open questions counted and, unless closed, its title and priority; only open increments (and closed ones asked for by id) with the fields a dispatcher decides on, never a body; and the holds as holds() reads them", () => withLibrary(backend, async ({ work, flight }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const form = await work.addCapability({ title: "Email form", story: story.id });
    const day = (offset: number): string => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const empty = await flight.createArc({ ...ARC, title: "Empty" });
    const drained = await flight.createArc({ ...ARC, title: "Drained" });
    const done = await flight.addIncrement({ arc: drained.id, ...WORK });
    await flight.closeIncrement(done.id, { pr: "#1", disposition: "landed" });
    const parked = await flight.createArc({ ...ARC, title: "Parked" });
    await flight.parkArc(parked.id, { until: "2999-01-01" });
    const live = await flight.createArc({ ...ARC, title: "Live", priority: 2 });
    const open = await flight.addIncrement({ arc: live.id, ...WORK, body: "x".repeat(5000), capabilities: [form.id], machine: "box" });
    const landed = await flight.addIncrement({ arc: live.id, ...WORK });
    await flight.closeIncrement(landed.id, { pr: "#2", disposition: "landed" });
    const asleep = await flight.createArc({ ...ARC, title: "Asleep" });
    const first = await flight.addIncrement({ arc: asleep.id, ...WORK });
    await flight.closeIncrement(first.id, { pr: "#3", disposition: "landed" });
    const dated = await flight.addIncrement({ arc: asleep.id, ...WORK });
    await flight.addWaitFor(dated.id, { releaser: "event", note: "deletion finishes", checkBack: day(4) });
    const after = await flight.addIncrement({ arc: asleep.id, ...WORK });
    await flight.addWaitFor(after.id, { releaser: "event", note: "the week ends", checkBack: day(9) });
    await flight.addWait(after.id, dated.id, "needs the deletion");
    const settled = await flight.raiseQuestion({ arc: asleep.id, ...ASK });
    await flight.editIncrement(after.id, { heldOn: [settled.id] });
    await flight.settleQuestion(settled.id, { answer: "Mailgun" });
    const asking = await flight.createArc({ ...ARC, title: "Asking" });
    const asked = await flight.addIncrement({ arc: asking.id, ...WORK });
    await flight.closeIncrement(asked.id, { note: "Not needed", disposition: "withdrawn" });
    await flight.raiseQuestion({ arc: asking.id, ...ASK });
    const at = new Date();

    const survey = await flight.workSurvey(at, { also: [landed.id] });
    const views = new Map((await flight.arcViews(at)).map((view) => [view.arc.id, view]));
    assert.deepEqual(survey.arcs.map(({ id }) => id).sort(), [...views.keys()].sort(), "every live arc");
    for (const arc of survey.arcs) {
      const view = views.get(arc.id)!;
      assert.equal(arc.state, view.state, `${view.arc.fields.title}'s state`);
      assert.equal(arc.wakes, view.wakes, `${view.arc.fields.title}'s wake day`);
      assert.equal(arc.openQuestions, view.questions.filter(({ fields }) => fields.lifecycle === "open").length);
      assert.equal(arc.createdAt, view.arc.createdAt);
      assert.equal(arc.title, view.state === "closed" ? undefined : view.arc.fields.title, "a closed arc's title is not read");
    }
    const state = new Map(survey.arcs.map((arc) => [arc.id, arc.state]));
    assert.deepEqual([empty, drained, parked, live, asleep, asking].map(({ id }) => state.get(id)), ["active", "closed", "parked", "active", "parked", "active"]);
    assert.equal(survey.arcs.find(({ id }) => id === live.id)?.priority, 2);
    assert.deepEqual(survey.increments.map(({ id }) => id).sort(), [open.id, landed.id, dated.id, after.id].sort(), "open work, and the closed increment asked for");
    for (const increment of survey.increments) assert.equal("body" in increment.fields, false, "no body is read");
    const mine = survey.increments.find(({ id }) => id === open.id)!;
    assert.deepEqual([mine.fields.title, mine.fields.capabilities, mine.fields.machine, mine.fields.parked], [WORK.title, [form.id], "box", open.fields.parked]);
    assert.equal(survey.increments.find(({ id }) => id === landed.id)?.fields.outcome?.disposition, "landed", "a followed one with how it closed");
    assert.deepEqual(survey.holds(), await flight.holds(at), "the holds, as holds() reads them");
    assert.deepEqual(survey.holds({ claimed: new Set([form.id]) }), await flight.holds(at, { claimed: new Set([form.id]) }));
    assert.equal((await flight.workSurvey(at, { closedTitles: true })).arcs.find(({ id }) => id === drained.id)?.title, "Drained", "closed arcs titled when asked");
  }));

  test("10.5 an increment moves to another live arc keeping its id, lifecycle and waits, the history recording the move and its reason; only open work moving to a closed arc is refused", () => withLibrary(backend, async ({ work, flight, transactions }) => {
    const from = await flight.createArc(ARC);
    const to = await flight.createArc(ARC);
    const blocker = await flight.addIncrement({ arc: from.id, ...WORK });
    const increment = await flight.addIncrement({ arc: from.id, ...WORK });
    await flight.advanceIncrement(increment.id, "active");
    await flight.addWait(increment.id, blocker.id, "needs the form first");

    const moved = await flight.moveIncrement(increment.id, to.id, "belongs with the launch work", { actor: "agent-m" });
    assert.equal(moved?.id, increment.id, "the same increment, not a copy");
    assert.equal(moved?.fields.arc, to.id);
    assert.equal(moved?.fields.status, "active");
    assert.deepEqual(moved?.fields.waits, [{ on: blocker.id, reason: "needs the form first" }], "its waits survive");
    assert.deepEqual((await flight.arcView(to.id))?.increments.map(({ id }) => id), [increment.id]);
    assert.deepEqual((await flight.arcView(from.id))?.increments.map(({ id }) => id), [blocker.id]);
    const last = (await transactions.history({ id: increment.id })).at(-1);
    assert.equal(last?.reason, "belongs with the launch work", "the history keeps why it moved");
    assert.equal(last?.actor, "agent-m");

    await flight.closeIncrement(blocker.id, { pr: "#1", disposition: "landed" });
    await flight.closeIncrement(increment.id, { pr: "#2", disposition: "landed" });
    const movedHistory = await flight.moveIncrement(blocker.id, to.id, "split the completed arc", { actor: "owner" });
    assert.equal(movedHistory?.fields.status, "closed");
    assert.deepEqual(movedHistory?.fields.outcome, { date: movedHistory?.fields.outcome?.date, disposition: "landed", pr: "#1" });
    assert.equal((await flight.arcView(from.id))?.state, "active", "an emptied arc is ready for its newly scoped work");
    assert.equal((await flight.arcView(to.id))?.state, "closed", "closed history does not reopen its destination");
    const historyMove = (await transactions.history({ id: blocker.id })).at(-1);
    assert.equal(historyMove?.reason, "split the completed arc");
    assert.equal(historyMove?.actor, "owner");

    const openArc = await flight.createArc(ARC);
    const open = await flight.addIncrement({ arc: openArc.id, ...WORK });
    const history = await transactions.history();
    let refusal = "";
    await assert.rejects(flight.moveIncrement(open.id, to.id, "new work"), (error: unknown) => error instanceof RangeError && (refusal = error.message).includes("closed"));
    await assert.rejects(flight.moveIncrement(increment.id, "arc_000000000000", "nowhere"), MissingReferenceError);
    assert.deepEqual(await transactions.history(), history, "nothing was written");
    assert.equal(await flight.moveIncrement("increment_000000000000", to.id, "ghost"), null);

    assert.match(refusal, new RegExp(`arc park ${to.id}.*arc unpark ${to.id}`));
    await flight.parkArc(to.id);
    await flight.moveIncrement(open.id, to.id, "new work");
    await flight.unparkArc(to.id);
    assert.equal((await flight.arcView(to.id))?.state, "active", "the open work it now holds keeps it active");
  }));

  test("10.4 an arc's intent and end state are required, and an arc written before they were is upgraded to carry them", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const history = await transactions.history();
    for (const field of ["intent", "endState"] as const) {
      const { [field]: _left, ...without } = ARC;
      await assert.rejects(
        flight.createArc(without as never),
        (error: unknown) => error instanceof SchemaError && error.fields.includes(field),
      );
    }
    assert.deepEqual(await transactions.history(), history, "nothing was written");

    await transactions.save({ id: "arc-old", type: "arc", version: 1, fields: { title: "Old arc", description: "Grow sign-up" } });
    const upgraded = await records.get("arc-old");
    assert.equal(upgraded?.version, 2);
    assert.equal((upgraded?.fields as { intent?: string }).intent, "Grow sign-up", "its description was its intent");
    assert.ok(((upgraded?.fields as { endState?: string }).endState ?? "") !== "", "and it carries an end state");
    assert.equal((await flight.arcView("arc-old"))?.state, "active");
    await flight.editArc("arc-old", { endState: "Sign-up doubled" });
    assert.equal((await transactions.get("arc-old"))?.version, 2, "an edit stores it upgraded, in place");
  }));
  test("10.31 an arc listing a story is returned by arcsFor(storyId), and an arc listing no stories is accepted; an arc listing a missing, retired or wrong-type story is refused, naming the first, with nothing written", () => withLibrary(backend, async ({ work, flight, records, transactions }) => {
    const story = await work.addStory({ title: "Visitor can sign up" });
    const other = await work.addStory({ title: "Visitor can sign in" });
    const unlisted = await work.addStory({ title: "Visitor can leave" });

    const research = await flight.createArc({ title: "Research: pricing", intent: "An intent", endState: "An end state" });
    assert.deepEqual((await transactions.get(research.id))?.fields, { title: "Research: pricing", intent: "An intent", endState: "An end state" });
    await laterThan(research);
    const spike = await flight.createArc({ title: "Spike", intent: "An intent", endState: "An end state", description: "Nothing to grow yet", stories: [] });
    assert.deepEqual((await transactions.get(spike.id))?.fields, { title: "Spike", intent: "An intent", endState: "An end state", description: "Nothing to grow yet", stories: [] });
    await laterThan(spike);

    const launches = await createInOrder(3, (n) =>
      flight.createArc({ title: `Launch ${n}`, intent: "An intent", endState: "An end state", stories: n === 1 ? [other.id, story.id] : [story.id] }),
    );
    const both = launches[1]!;
    const invite = await flight.createArc({ title: "Invite friends", intent: "An intent", endState: "An end state", stories: [other.id] });

    assert.deepEqual(await flight.arcsFor(story.id), launches, "every arc listing the story, as stored, in creation order");
    assert.deepEqual(await flight.arcsFor(other.id), [both, invite]);
    assert.deepEqual(await flight.arcsFor(unlisted.id), [], "a story no arc lists");
    assert.deepEqual(await flight.arcsFor("story_000000000000"), [], "an id naming no story");

    assert.deepEqual((await work.projectTree()).arcs, [
      { id: research.id, title: "Research: pricing", stories: [] },
      { id: spike.id, title: "Spike", description: "Nothing to grow yet", stories: [] },
      ...launches.map((arc, n) => ({ id: arc.id, title: `Launch ${n}`, stories: n === 1 ? [other.id, story.id] : [story.id] })),
      { id: invite.id, title: "Invite friends", stories: [other.id] },
    ]);

    await records.retire(launches[0]!.id, "folded into Launch 1");
    assert.deepEqual(await flight.arcsFor(story.id), launches.slice(1));

    const retiredStory = await work.addStory({ title: "Visitor can pay" });
    await records.retire(retiredStory.id, "out of scope");
    const capability = await work.addCapability({ title: "Email form", story: story.id });
    const before = await transactions.history();
    const refused: [stories: string[], id: string, found?: string][] = [
      [["story_000000000000"], "story_000000000000"],
      [[story.id, retiredStory.id], retiredStory.id],
      [[story.id, other.id, capability.id, "story_000000000000"], capability.id, "capability"],
    ];
    for (const [stories, id, found] of refused) {
      const fields = { title: "Launch v2", intent: "An intent", endState: "An end state", stories };
      for (const attempt of [() => flight.createArc(fields), () => flight.editArc(invite.id, { stories })]) {
        await assert.rejects(attempt(), (error: unknown) => error instanceof MissingReferenceError && error.field === "stories" && error.id === id && error.found === found && error.message.includes(JSON.stringify(id)));
      }
    }
    for (const bad of ["story_\u0000", "story_\uD83C"]) {
      await assert.rejects(flight.createArc({ title: "Launch v2", intent: "An intent", endState: "An end state", stories: [story.id, bad] }), (error: unknown) => error instanceof SchemaError && error.type === "arc" && error.fields.includes("stories"));
    }
    await assert.rejects(flight.createArc({ id: both.id, title: "Replaced?", intent: "An intent", endState: "An end state" } as never), (error: unknown) => error instanceof SchemaError && error.type === "arc" && error.fields.includes("id"));
    assert.equal(await flight.editArc(capability.id, { title: "A capability, not an arc" }), null, "only a live arc is edited");
    assert.deepEqual(await transactions.history(), before, "none of them wrote anything");

    const launch = await flight.createArc({ title: "Launch v2", intent: "An intent", endState: "An end state", stories: [story.id, other.id] });
    assert.deepEqual((await transactions.get(launch.id))?.fields.stories, [story.id, other.id]);
    assert.deepEqual((await flight.editArc(invite.id, { stories: [unlisted.id] }, { read: { stories: [other.id] } }))?.fields.stories, [unlisted.id]);
  }));
});
