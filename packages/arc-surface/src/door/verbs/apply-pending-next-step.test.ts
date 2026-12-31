import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { copyFileSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";
import type { DoorWords, Verb, VerbInputs } from "@storytree/library/verbs";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { stubSessions } from "./testing/sessions.js";
import { ARC_FAMILIES, type ArcVerbContext } from "./index.js";

const DOORS: readonly DoorWords[] = [
  { door: "command", say: (step) => (step.command === undefined ? `the ${step.tool!} tool` : `storytree ${step.command}`) },
  { door: "tool", say: (step) => step.tool ?? `storytree ${step.command!}` },
];

test("3.114 · apply-pending that leaves a stale change names `storytree library read <increment>` for the increment it queued it as, in the command line's words and the MCP server's alike", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  const folder = await mkdtemp(path.join(tmpdir(), "apply-pending-"));
  const PATH = process.env.PATH;
  t.after(async () => {
    process.env.PATH = PATH;
    try {
      await removeTemp(folder);
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const gh = path.join(folder, process.platform === "win32" ? "gh.exe" : "gh");
  if (process.platform === "win32") copyFileSync(process.execPath, gh);
  else symlinkSync(process.execPath, gh);
  writeFileSync(path.join(folder, "pr"), "process.stdout.write(JSON.stringify({ number: Number(process.argv[3]), state: 'MERGED', mergedAt: '2026-10-31T12:00:00Z', isCrossRepository: false }));\n");
  process.env.PATH = [folder, PATH ?? ""].join(path.delimiter);

  const increments = ARC_FAMILIES.find((family) => family.name === "arc")!.families!.find((family) => family.name === "increment")!;
  const applyPending = increments.verbs.find((one) => "name" in one.command && one.command.name === "apply-pending") as Verb<VerbInputs, ArcVerbContext>;
  const context: ArcVerbContext = { library, sessions: stubSessions(), project, session: "person:test", folder, writer: { actor: "person:test" } };
  const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" });
  const story = await library.addStory({ title: "Visitor can sign up" });

  for (const words of DOORS) {
    const form = await library.addCapability({ title: `Form for the ${words.door} door`, story: story.id });
    const pending = await workRecords(library).addIncrement({ arc: arc.id, title: `Describe it, ${words.door}`, objective: "Describe it", body: "Red then green" });
    await workRecords(library).advanceIncrement(pending.id, "active");
    await workRecords(library).pendChange(pending.id, { record: form.id, fields: { description: "Where they type it" } });
    await library.editCapability(form.id, { description: "Where they sign up" });

    const answer = await applyPending.act({ increment: pending.id, pr: "#151" }, context, words);

    assert.match(answer.text, new RegExp(`${form.id}: stale`), answer.text);
    const queued = /queued as (increment_[0-9a-f]+) to redo by hand/.exec(answer.text)?.[1];
    assert.ok(queued !== undefined, answer.text);
    assert.equal((await library.get(queued))?.type, "increment", answer.text);
    assert.deepEqual((answer.next ?? []).map((step) => words.say(step)), [`storytree library read ${queued}`], `${words.door} door`);
  }
});
