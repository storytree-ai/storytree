import assert from "node:assert/strict";
import { test } from "node:test";

import { LifecycleError, listedNotice, RetireRefusedError, WaitLoopError, type SchemaRecord } from "@storytree/library";
import * as libraryCommands from "@storytree/library/commands";
import { fyiLine } from "@storytree/library/fyi";
import { refuseOwnedFiles } from "@storytree/library/owned-files";
import { withLibrary } from "@storytree/library/testing/pg";

type Rules = typeof import("./commands.js");

const LIBRARY: Rules = {
  editPlanRecord: libraryCommands.editPlanRecord,
  heldIncrement: libraryCommands.heldIncrement,
  heldPending: libraryCommands.heldPending,
  heldSaid: libraryCommands.heldSaid,
  holdNewPlan: libraryCommands.holdNewPlan,
  holdPlanChange: libraryCommands.holdPlanChange,
  refuseHeldIncrementEdit: libraryCommands.refuseHeldIncrementEdit,
  refuseHeldPlanWrite: libraryCommands.refuseHeldPlanWrite,
  refuseHeldUnstart: libraryCommands.refuseHeldUnstart,
  refuseHoldOffArc: libraryCommands.refuseHoldOffArc,
  refuseNoneNeededOverwrite: libraryCommands.refuseNoneNeededOverwrite,
  refuseSharedCapability: libraryCommands.refuseSharedCapability,
  renumberedSaid: libraryCommands.renumberedSaid,
  waitingRecord: libraryCommands.waitingRecord,
  overtakenSaid: libraryCommands.overtakenSaid,
  mergedOvertakes: libraryCommands.mergedOvertakes,
  fyiLine,
  refuseOwnedFiles,
  listedNotice,
  LifecycleError,
  RetireRefusedError,
  WaitLoopError,
};

async function bothRules(): Promise<readonly (readonly [string, Rules])[]> {
  const entry = "@storytree/work-records/commands";
  const handed = (await import(entry).catch((refused: Error) => assert.fail(`${entry} cannot be loaded: ${refused.message}`))) as Rules;
  for (const name of Object.keys(LIBRARY)) assert.equal(typeof handed[name as keyof Rules], "function", `${entry} hands on ${name}`);
  return [["Work records", handed], ["the library", LIBRARY]];
}

const BY = { actor: "session:lane" };
const SINCE = "2026-11-24T14:00:00.000Z";

type Claim = Parameters<Rules["heldIncrement"]>[0][number];

const fyi = (fields: Partial<SchemaRecord<"fyi">["fields"]>, id = "fyi_000000000001") =>
  ({ id, type: "fyi", fields: { title: "Stuck", what: "No mail key\nand no sender", about: "arc_000000000001", by: "session:lane", at: "2026-11-24T14:05:09.000Z", ...fields } }) as SchemaRecord<"fyi">;

test("1.5 · what an increment overtakes, the notice on a shared listing, an FYI's line, what a held plan change says and which increment edits are refused on the claims alone answer from Work records as from The library", async () => {
  for (const [whose, rules] of await bothRules()) {
    const overtaking = { id: "increment_00000000000b", title: "Mail by \"Postmark\"", date: "2026-11-25", noLongerHolds: "Mailgun is used" };
    assert.equal(rules.overtakenSaid({ ...overtaking, extent: "whole" }), 'Overtaken whole by increment_00000000000b "Mail by "Postmark"", landed 2026-11-25: Mailgun is used', whose);
    assert.equal(rules.overtakenSaid({ ...overtaking, extent: "part" }), 'Overtaken in part by increment_00000000000b "Mail by "Postmark"", landed 2026-11-25: Mailgun is used', whose);

    const one = { increment: "increment_000000000001", extent: "part" as const, noLongerHolds: "one" };
    const two = { increment: "increment_000000000002", extent: "part" as const, noLongerHolds: "two" };
    const three = { increment: "increment_000000000003", extent: "whole" as const, noLongerHolds: "three" };
    const again = { increment: "increment_000000000001", extent: "whole" as const, noLongerHolds: "one, wholly" };
    assert.deepEqual(rules.mergedOvertakes([one, two], [three, again]), [two, three, again], `${whose}: a given entry replaces the stored one for its increment`);
    assert.deepEqual(rules.mergedOvertakes(undefined, [one]), [one], whose);

    const listing = { increment: "increment_000000000001", title: "Thank them", arc: "arc_000000000001", capabilities: ["capability_00000000000a"] };
    assert.equal(rules.listedNotice(listing), 'Note: capability_00000000000a is also on the capabilities list of open increment increment_000000000001 ("Thank them", on arc arc_000000000001); your edit is saved', whose);
    assert.equal(
      rules.listedNotice({ ...listing, capabilities: ["capability_00000000000a", "capability_00000000000b"] }),
      'Note: capability_00000000000a, capability_00000000000b are also on the capabilities list of open increment increment_000000000001 ("Thank them", on arc arc_000000000001); your edit is saved',
      whose,
    );

    assert.equal(rules.fyiLine(fyi({}), false), "  2026-11-24 14:05  fyi_000000000001  Stuck\n      No mail key (about arc_000000000001, by session:lane)", whose);
    assert.equal(rules.fyiLine(fyi({}), true), "  2026-11-24 14:05  fyi_000000000001  Stuck\n      No mail key (about arc_000000000001, by session:lane, unplaced)", whose);
    assert.equal(
      rules.fyiLine(fyi({ reason: "stuck", arc: "arc_000000000002", answers: "voice.note_000000000000" }), true, [fyi({}, "fyi_000000000002"), fyi({}, "fyi_000000000003")]),
      "  2026-11-24 14:05  fyi_000000000001  Stuck\n      No mail key (about arc_000000000001, by session:lane, reason stuck, on arc_000000000002, folds fyi_000000000002, fyi_000000000003, answers voice.note_000000000000)",
      whose,
    );

    const lane: Claim = { session: "lane", increment: "increment_00000000000a", since: SINCE, branch: "claude/thank-them", holder: "live" };
    const later: Claim = { session: "lane", increment: "increment_00000000000b", since: "2026-11-24T15:00:00.000Z", branch: "claude/mail", holder: "live" };
    assert.equal(rules.heldIncrement([lane], "lane"), "increment_00000000000a", whose);
    assert.equal(rules.heldIncrement([later, lane], "lane"), "increment_00000000000b", `${whose}: the last claimed`);
    assert.equal(rules.heldIncrement([{ ...lane, branch: "claude/thank-00000000000a" }, later], "lane"), "increment_00000000000a", `${whose}: the one its branch names`);
    for (const branch of ["main", "master", undefined]) assert.equal(rules.heldIncrement([{ ...lane, branch }], "lane"), undefined, `${whose}: ${branch}`);
    assert.equal(rules.heldIncrement([lane], "other"), undefined, whose);

    assert.equal(rules.heldSaid("increment_00000000000a"), "pending on increment increment_00000000000a; the live plan is unchanged until it applies when increment_00000000000a lands, at its pull request's merge or, for one that lands with no storytree pull request, when it closes landed. Reading the increment lists it.", whose);
    const renamed = (number: string) => `: rename its tests' titles to ${number}, since a test's number is what credits its contract.`;
    assert.equal(rules.renumberedSaid("1.1 · Greets", "2.3 · Greets", false), ` Renumbered 1.1 to 2.3${renamed("2.3")}`, whose);
    assert.equal(rules.renumberedSaid("1.1 · Greets", "2.3 · Greets", true), ` Its number 1.1 becomes 2.3 when the change applies${renamed("2.3")}`, whose);
    assert.equal(rules.renumberedSaid("Greets", "2.3 · Greets", true), ` It takes number 2.3 when the change applies${renamed("2.3")}`, whose);
    assert.equal(rules.renumberedSaid("1.1 · Greets", "1.1 · Greets by name", false), "", whose);

    const held: Claim = { ...lane, label: "lane", reason: "building it" };
    const had = ["capability_00000000000a", "capability_00000000000b"];
    const appendOnly = "so another session does not";
    assert.equal(
      rules.refuseHeldIncrementEdit([held], "other", "increment_00000000000a", { body: "New" }, had),
      `Refused, nothing written: increment_00000000000a is held by lane session lane (building it), ${appendOnly} rewrite its body: the lane builds to the text and the list it took. Append instead (append-body, \`--append-body\`), add capabilities and keep the ones listed, or take other work.`,
      whose,
    );
    assert.equal(
      rules.refuseHeldIncrementEdit([held], "other", "increment_00000000000a", { capabilities: ["capability_00000000000b", "capability_00000000000c"] }, had),
      `Refused, nothing written: increment_00000000000a is held by lane session lane (building it), ${appendOnly} drop capability_00000000000a from its capabilities list: the lane builds to the text and the list it took. Append instead (append-body, \`--append-body\`), add capabilities and keep the ones listed, or take other work.`,
      whose,
    );
    for (const session of ["lane", "person:owner"]) assert.equal(rules.refuseHeldIncrementEdit([held], session, "increment_00000000000a", { body: "New" }, had), undefined, `${whose}: ${session}`);
    assert.equal(rules.refuseHeldIncrementEdit([held], "other", "increment_00000000000a", { capabilities: [...had, "capability_00000000000c"] }, had), undefined, `${whose}: only adds`);
    assert.equal(rules.refuseHeldIncrementEdit([{ ...held, holder: "dead" }], "other", "increment_00000000000a", { body: "New" }, had), undefined, `${whose}: its holder is not live`);

    assert.equal(rules.refuseHeldUnstart([held], "increment_00000000000a"), "increment_00000000000a is held by lane session lane (building it): it is work in progress. Its holder releases it, which returns it to proposal.", whose);
    assert.equal(rules.refuseHeldUnstart([held], "increment_00000000000b"), undefined, whose);

    assert.equal(
      rules.refuseNoneNeededOverwrite("increment_00000000000a", "Docs only", had, false),
      'increment_00000000000a holds a none-needed reason ("Docs only"): give --none-needed none in the same edit to clear it before setting capabilities',
      whose,
    );
    assert.equal(rules.refuseNoneNeededOverwrite("increment_00000000000a", "Docs only", had, true), undefined, whose);
    assert.equal(rules.refuseNoneNeededOverwrite("increment_00000000000a", "Docs only", [], false), undefined, whose);
    assert.equal(rules.refuseNoneNeededOverwrite("increment_00000000000a", undefined, had, false), undefined, whose);

    assert.equal(
      rules.refuseHoldOffArc(["increment_00000000000a", "increment_00000000000b"], ["increment_00000000000a"], "arc_000000000001"),
      "increment_00000000000b is not an increment on arc_000000000001: hold it afterwards with `storytree arc increment edit increment_00000000000b --held-on <question>`",
      whose,
    );
    assert.equal(
      rules.refuseHoldOffArc(["increment_00000000000b"], [], undefined),
      "increment_00000000000b is not an increment on the question's arc: hold it afterwards with `storytree arc increment edit increment_00000000000b --held-on <question>`",
      whose,
    );
    assert.equal(rules.refuseHoldOffArc(["increment_00000000000a"], ["increment_00000000000a"], "arc_000000000001"), undefined, whose);
  }
});

test("1.5 · whether a plan change waits on a held increment, what then waits there, and which plan writes and capability listings another session is refused answer from Work records as from The library", async () => {
  for (const [whose, rules] of await bothRules()) {
    await withLibrary(async (library) => {
      const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
      const story = await library.addStory({ title: "Sign up" });
      const form = await library.addCapability({ story: story.id, title: "Form" });
      const thanks = await library.addCapability({ story: story.id, title: "Thanks page" });
      const mail = await library.addCapability({ story: story.id, title: "Welcome mail" });
      const live = await library.addEdge({ from: thanks.id, to: mail.id });
      const increment = await library.addIncrement({ arc: arc.id, title: "Thank them", objective: "Link them", body: "Red then green", capabilities: [form.id] });
      await library.advanceIncrement(increment.id, "active");
      const lane: Claim = { session: "lane", increment: increment.id, since: SINCE, branch: "claude/thank-them", holder: "live", label: "lane", reason: "building it" };
      const claims = [lane];
      const fieldsOf = async (id: string) => ((await library.get(id))?.fields ?? {}) as Record<string, unknown>;
      const waiting = async () => ((await fieldsOf(increment.id))["pending"] ?? []) as { record: string; type: string; after?: Record<string, unknown> }[];

      assert.deepEqual(await rules.heldPending(library, claims, "lane"), [], whose);
      assert.equal(await rules.holdPlanChange(library, claims, "other", { record: form.id, fields: { description: "Theirs" } }, BY), undefined, `${whose}: a session holding no increment`);
      assert.deepEqual(await waiting(), [], whose);
      assert.equal(await rules.holdPlanChange(library, claims, "lane", { record: form.id, fields: { description: "Where they type it" } }, BY), increment.id, whose);
      assert.equal((await fieldsOf(form.id))["description"], undefined, `${whose}: the live plan is unchanged`);
      assert.deepEqual((await waiting()).map((change) => change.record), [form.id], whose);

      assert.equal(await rules.holdNewPlan(library, claims, "other", { type: "edge", fields: { from: form.id, to: thanks.id } }, BY), undefined, whose);
      const edge = await rules.holdNewPlan(library, claims, "lane", { type: "edge", fields: { from: form.id, to: thanks.id } }, BY);
      assert.ok(edge !== undefined, `${whose}: a new link waits`);
      assert.equal(edge.held, increment.id, whose);
      assert.equal(await library.get(edge.pending.record), null, `${whose}: it is not live`);
      assert.equal(await rules.holdNewPlan(library, claims, "lane", { type: "contract", fields: { edge: live.id, title: "Mails them" } }, BY), undefined, `${whose}: a contract on a live link does not wait`);
      const contract = await rules.holdNewPlan(library, claims, "lane", { type: "contract", fields: { edge: edge.pending.record, title: "Thanks them by name" } }, BY);
      assert.ok(contract !== undefined, `${whose}: a contract on a waiting link waits with it`);
      assert.deepEqual((await rules.heldPending(library, claims, "lane")).map((change) => change.record), [form.id, edge.pending.record, contract.pending.record], whose);
      assert.deepEqual(await rules.waitingRecord(library, claims, "lane", edge.pending.record), { increment: increment.id, change: (await waiting()).find((change) => change.record === edge.pending.record) }, whose);
      assert.equal(await rules.waitingRecord(library, claims, "lane", live.id), undefined, whose);

      assert.deepEqual(await rules.editPlanRecord(library, claims, "lane", { type: "capability", id: thanks.id, fields: { description: "Where they land" } }, BY), { held: increment.id }, whose);
      assert.equal((await fieldsOf(thanks.id))["description"], undefined, whose);
      const written = await rules.editPlanRecord(library, claims, "lane", { type: "capability", id: mail.id, fields: { description: "Sent at once" }, live: true }, BY);
      assert.ok(written !== null && "edited" in written, `${whose}: an edit asked live is written`);
      assert.equal((await fieldsOf(mail.id))["description"], "Sent at once", whose);
      assert.deepEqual(
        await rules.editPlanRecord(library, claims, "lane", { type: "capability", id: mail.id, fields: { description: "Never" }, increment: "increment_000000000000" }, BY),
        { refused: `Refused, nothing written: --increment increment_000000000000 names an increment this session does not hold claimed on a branch, while it holds ${increment.id}, so the edit would wait on the wrong one. Claim increment_000000000000 from its worktree, name ${increment.id} instead, give the edit without --increment (it waits on ${increment.id}), or give --live.` },
        whose,
      );
      assert.equal((await fieldsOf(mail.id))["description"], "Sent at once", whose);

      const formLane: Claim = { session: "form-lane", capability: form.id, since: SINCE, holder: "live" };
      const backOff = (id: string, session: string, where: string) =>
        `Refused, nothing written: ${id} is on capability ${form.id}, and live session ${session} ${where}, so another session does not add, edit or retire its contracts. Back off (ADR-0944 D3): wait on that capability's claim (the set_wait tool with on: ${form.id}, or \`storytree arc increment wait <increment> --on ${form.id} --reason …\`), which clears when ${session} releases it, and take other work.`;
      assert.equal(await rules.refuseHeldPlanWrite(library, [formLane], "other", form.id), backOff(form.id, "form-lane", "holds it"), whose);
      assert.equal(await rules.refuseHeldPlanWrite(library, [lane], "other", form.id), backOff(form.id, "lane", `holds it on the capabilities list of ${increment.id}`), whose);
      for (const session of ["form-lane", "person:owner"]) assert.equal(await rules.refuseHeldPlanWrite(library, [formLane], session, form.id), undefined, `${whose}: ${session}`);
      assert.equal(await rules.refuseHeldPlanWrite(library, [formLane], "other", mail.id), undefined, `${whose}: nobody holds it`);

      assert.equal(
        await rules.refuseSharedCapability(library, claims, "other", "increment_000000000000", [mail.id, form.id]),
        `${form.id} is already on the capabilities list of ${increment.id}, which lane session lane holds (building it): two sessions never plan changes to the same capability (ADR-1528 D3). Leave it off this list, or take other work.`,
        whose,
      );
      assert.equal(await rules.refuseSharedCapability(library, claims, "other", "increment_000000000000", [mail.id]), undefined, whose);
      assert.equal(await rules.refuseSharedCapability(library, claims, "other", increment.id, [form.id]), undefined, `${whose}: its own list`);
    });
  }
});

test("1.5 · the errors Work records hands on for a refused step, a refused retirement and a waiting loop are the ones The library refuses with", async () => {
  for (const [whose, rules] of await bothRules()) {
    await withLibrary(async (library) => {
      const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
      const other = await library.createArc({ title: "Mail", intent: "Send it", endState: "Mail arrives" });
      const story = await library.addStory({ title: "Sign up" });
      const form = await library.addCapability({ story: story.id, title: "Form" });
      const thanks = await library.addCapability({ story: story.id, title: "Thanks page", dependsOn: [form.id] });
      const increment = await library.addIncrement({ arc: arc.id, title: "Thank them", objective: "Link them", body: "Red then green" });
      await library.advanceIncrement(increment.id, "active");

      await assert.rejects(library.advanceIncrement(increment.id, "active"), (refused: unknown) => {
        assert.ok(refused instanceof rules.LifecycleError, `${whose}: ${String(refused)}`);
        assert.deepEqual([refused.name, refused.id, refused.from, refused.to], ["LifecycleError", increment.id, "active", "active"], whose);
        assert.equal(refused.message, `increment "${increment.id}" is active, and moves only forward (proposal → active → closed): it cannot become active`, whose);
        return true;
      });
      await assert.rejects(library.retire(form.id, "No longer used"), (refused: unknown) => {
        assert.ok(refused instanceof rules.RetireRefusedError, `${whose}: ${String(refused)}`);
        assert.deepEqual([refused.name, refused.id, refused.heldBy], ["RetireRefusedError", form.id, [thanks.id]], whose);
        assert.equal(refused.message, `capability "${form.id}" cannot be retired: "${thanks.id}" depend on it (take it off their dependsOn first)`, whose);
        return true;
      });
      await library.addWait(arc.id, other.id, "the mail first");
      await assert.rejects(library.addWait(other.id, arc.id, "the form first"), (refused: unknown) => {
        assert.ok(refused instanceof rules.WaitLoopError, `${whose}: ${String(refused)}`);
        assert.deepEqual([refused.name, refused.path], ["WaitLoopError", [other.id, arc.id, other.id]], whose);
        assert.equal(refused.message, `wait loop: ${other.id} → ${arc.id} → ${other.id} (work may not wait on itself, directly or through other arcs and increments)`, whose);
        return true;
      });
    });
  }
});
