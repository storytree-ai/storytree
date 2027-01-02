import assert from "node:assert/strict";
import { tmpdir } from "node:os";

import type { Library } from "../../../index.js";
import { mounted, VerbRefusal, type DoorWords } from "../verbs.js";
import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

export async function assertEditRefusedAsUnwritable(owner: Library, cloud: Library, id: string, kind: string, fields: Record<string, string>): Promise<void> {
  await assertRefusedAsUnwritable(owner, cloud, "edit", id, kind, (read) => ({ "<id>": id, "<fields>": fields, read }));
}

async function assertRefusedAsUnwritable(owner: Library, cloud: Library, name: "edit" | "retire", id: string, kind: string, inputs: (read: string) => Record<string, unknown>): Promise<void> {
  const verb = LIBRARY_FAMILIES.find((one) => one.name === "library")!.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = { library: cloud, project: cloud.name, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" }, claims: async () => [], testedNumbers: async () => ({ tested: [], untested: [] }) };
  const written = await owner.get(id);
  const history = await owner.history({ id });
  assert.ok(written !== null, `${kind}: the record is live before the ${name}`);

  const refusal: unknown = await verb.act(inputs(String(history.at(-1)?.seq)) as never, context, WORDS).then(
    (answer) => assert.fail(`${kind}: not refused: ${answer.text}`),
    (error: unknown) => error,
  );

  assert.ok(refusal instanceof VerbRefusal, `${kind}: ${String(refusal)}`);
  const said = refusal.message;
  assert.doesNotMatch(said, /no live|no record|no such|not found|does not exist/i, `${kind}: ${said}`);
  assert.match(said, /\baccount\b/i, `${kind}: ${said}`);
  assert.match(said, /\b(may not|cannot|can't) write\b/i, `${kind}: ${said}`);
  assert.match(said.replaceAll(id, ""), new RegExp(`\\b${kind}\\b`), `${kind}: ${said}`);
  assert.match(said, /library's host\b/i, `${kind}: ${said}`);
  assert.match(said, /owner's (own )?computer\b/i, `${kind}: ${said}`);
  assert.deepEqual(await owner.get(id), written, `${kind}: the record is unchanged`);
  assert.deepEqual(await owner.history({ id }), history, `${kind}: nothing was written`);
}

export async function assertRetireRefusedAsUnwritable(owner: Library, cloud: Library, id: string, kind: string): Promise<void> {
  await assertRefusedAsUnwritable(owner, cloud, "retire", id, kind, () => ({ id, reason: "Overtaken" }));
}
