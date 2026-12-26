import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";

import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { mounted, VerbRefusal, type DoorWords } from "../../door/commands/verbs.js";
import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { refuseHeldPlanWrite, type PlanClaim } from "./plan-hold.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

const verbOf = (name: string) => LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === name)!;

async function waitingContract(t: TestContext) {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const arc = await library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
  const story = await library.addStory({ title: "Sign up" });
  const form = await library.addCapability({ story: story.id, title: "Form" });
  const thanks = await library.addCapability({ story: story.id, title: "Thanks page" });
  const mail = await library.addCapability({ story: story.id, title: "Welcome mail" });
  const increment = await library.addIncrement({ arc: arc.id, title: "Thank them", objective: "Link them", body: "Red then green" });
  await library.advanceIncrement(increment.id, "active");
  const lane: PlanClaim = { session: "lane", increment: increment.id, since: "2026-11-24T14:00:00.000Z", branch: "claude/thank-them", holder: "live" };
  let claims: readonly PlanClaim[] = [lane];
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => claims,
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };
  const added = async (kind: "edge" | "contract", fields: Record<string, string>): Promise<string> => {
    const made = await verbOf("new").act({ "<kind>": kind, "<fields>": fields }, context, WORDS);
    const id = new RegExp(`${kind}_[0-9a-f]{12}`).exec(made.text)?.[0];
    assert.ok(id !== undefined, made.text);
    assert.equal(await library.get(id), null, `it waits: ${made.text}`);
    return id;
  };
  const edge = await added("edge", { from: form.id, to: thanks.id });
  const contract = await added("contract", { edge, title: "Thanks them by name" });
  const since = "2026-11-24T15:00:00.000Z";
  const claimedByAnother: readonly PlanClaim[] = [lane, { session: "form-lane", capability: form.id, since, holder: "live" }];
  const claimedByItself: readonly PlanClaim[] = [lane, { session: "lane", capability: form.id, since, holder: "live" }, { session: "mail-lane", capability: mail.id, since, holder: "live" }];
  const claim = (next: readonly PlanClaim[]): void => void (claims = next);
  const pending = async () => ((await library.get(increment.id))?.fields as { pending?: { record: string; after?: { title?: string } }[] }).pending ?? [];
  return { library, arc, form, mail, edge, contract, lane, context, claim, claimedByAnother, claimedByItself, pending };
}

const refusal = (session: string, capability: string) => (error: unknown) => {
  assert.ok(error instanceof VerbRefusal, String(error));
  for (const part of ["nothing written", session, capability, "wait on that capability's claim"]) assert.ok(error.message.includes(part), `names ${part}: ${error.message}`);
  return true;
};

test("10.64 · Given another live session claims the capability a waiting link starts from, directly or on its claimed increment's list, the shared rule refuses a write to a contract waiting on that link, naming the holder, the capability and to wait on its claim; the capability's own holder is not refused", async (t) => {
  const { library, arc, form, contract, lane, claimedByAnother, claimedByItself } = await waitingContract(t);
  const listing = await library.addIncrement({ arc: arc.id, title: "Form copy", objective: "Reword it", body: "Red then green" });
  await library.editIncrement(listing.id, { capabilities: [form.id] });
  await library.advanceIncrement(listing.id, "active");
  const listed: readonly PlanClaim[] = [lane, { session: "copy-lane", increment: listing.id, since: "2026-11-24T15:00:00.000Z", holder: "live" }];

  for (const [claims, holder] of [[claimedByAnother, "form-lane"], [listed, "copy-lane"]] as const) {
    const said = await refuseHeldPlanWrite(library, claims, "lane", contract);
    assert.ok(said !== undefined, `refused while ${holder} holds ${form.id}`);
    for (const part of ["nothing written", holder, form.id, "wait on that capability's claim"]) assert.ok(said.includes(part), `names ${part}: ${said}`);
  }
  assert.equal(await refuseHeldPlanWrite(library, claimedByItself, "lane", contract), undefined);
});

test("10.64 · library edit of a waiting contract, while another live session claims the capability its link starts from, is refused with nothing written; the capability's own holder's edit is taken", async (t) => {
  const { form, edge, contract, context, claim, claimedByAnother, claimedByItself, pending } = await waitingContract(t);
  const edit = (title: string) => verbOf("edit").act({ "<id>": contract, "<fields>": { title }, live: false }, context, WORDS);
  const before = await pending();

  claim(claimedByAnother);
  await assert.rejects(edit("Thanks them by surname"), refusal("form-lane", form.id));
  assert.deepEqual(await pending(), before, "nothing was written");

  claim(claimedByItself);
  await edit("Thanks them by surname");
  assert.deepEqual((await pending()).map(({ record, after }) => [record, after?.title]), [[edge, undefined], [contract, "1.1 · Thanks them by surname"]]);
});

test("10.64 · library retire of a waiting contract, while another live session claims the capability its link starts from, is refused with nothing written; the capability's own holder's retire takes it off the increment", async (t) => {
  const { form, edge, contract, context, claim, claimedByAnother, claimedByItself, pending } = await waitingContract(t);
  const retire = () => verbOf("retire").act({ id: contract, reason: "overtaken" }, context, WORDS);
  const before = await pending();

  claim(claimedByAnother);
  await assert.rejects(retire(), refusal("form-lane", form.id));
  assert.deepEqual(await pending(), before, "nothing was written");

  claim(claimedByItself);
  await retire();
  assert.deepEqual((await pending()).map(({ record }) => record), [edge]);
});
