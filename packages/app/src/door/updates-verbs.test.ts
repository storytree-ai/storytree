import assert from "node:assert/strict";
import { test } from "node:test";

import { type DoorWords, mounted } from "@storytree/library/verbs";

import { RELEASE_FAMILIES } from "./updates-verbs.js";

test("4.16 the declared `release pin` is the command line's alone: pinning stable is the owner's own act, and no agent is offered a tool for it", () => {
  const [release] = RELEASE_FAMILIES;
  assert.equal(release!.name, "release");
  const pin = release!.verbs.find((each) => mounted(each.command) && each.command.name === "pin")!;
  assert.equal(mounted(pin.tool), false);
});

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

function pruneHistory() {
  const [release] = RELEASE_FAMILIES;
  const found = release!.verbs.find((each) => mounted(each.command) && each.command.name === "prune-history");
  assert.ok(found, "the release family declares a prune-history verb");
  return found;
}

function fakeLibrary() {
  const calls: { keep: readonly string[]; apply: boolean; now?: Date }[] = [];
  return {
    calls,
    pruneHealthRepeats: async (call: { keep: readonly string[]; apply: boolean; now?: Date }) => {
      calls.push(call);
      return { rows: 7341, bytes: 512 };
    },
  };
}

const named = [
  "contract_0e1240b3e677",
  "contract_23e27a9b7e41",
  "contract_42255f86bb07",
  "contract_67d023b8c77f",
  "contract_737fde274bff",
  "contract_7c6061e3f4cf",
  "contract_977c12203d93",
  "contract_b36003348949",
  "contract_b6fdfe31acec",
  "contract_c1a39674d85d",
  "contract_c58268454e54",
  "contract_e2f4b79c7350",
  "contract_efbcae0d58f6",
  "contract_f08c833c4147",
  "contract_f93fcab7b3c3",
  "contract_f97f8284b6f8",
];

test("4.53 · `release prune-history` without --apply asks the library for a dry run, keeping every contract the action catalogue names as an action's owner, and prints the rows and bytes it would delete without saying it deleted them", async () => {
  const library = fakeLibrary();
  const answer = await pruneHistory().act({ apply: false }, { folder: process.cwd(), library, project: "storytree", session: "s-1" }, WORDS);

  assert.equal(library.calls.length, 1);
  assert.equal(library.calls[0]!.apply, false);
  assert.deepEqual([...new Set(library.calls[0]!.keep)].sort(), named, "every catalogue owner's contract is kept");
  assert.match(answer.text, /\b7341\b/, "the rows");
  assert.match(answer.text, /\b512\b/, "the bytes");
  assert.doesNotMatch(answer.text, /deleted/i, "nothing was deleted");
});

test("4.53 · `release prune-history --apply` asks the library to delete, keeping every contract the action catalogue names as an action's owner, and prints the rows and bytes it deleted", async () => {
  const library = fakeLibrary();
  const answer = await pruneHistory().act({ apply: true }, { folder: process.cwd(), library, project: "storytree", session: "s-1" }, WORDS);

  assert.equal(library.calls.length, 1);
  assert.equal(library.calls[0]!.apply, true);
  assert.deepEqual([...new Set(library.calls[0]!.keep)].sort(), named, "every catalogue owner's contract is kept");
  assert.match(answer.text, /deleted/i, "it says it deleted");
  assert.match(answer.text, /\b7341\b/, "the rows");
  assert.match(answer.text, /\b512\b/, "the bytes");
});
