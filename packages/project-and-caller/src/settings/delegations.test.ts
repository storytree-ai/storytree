import assert from "node:assert/strict";
import test from "node:test";

import type { Library } from "@storytree/library";

import { standingDelegations } from "./delegations.js";

type Definitions = Awaited<ReturnType<Library["definitions"]>>;

function libraryDefining(...terms: readonly (readonly [term: string, meaning: string])[]): Pick<Library, "definitions"> {
  return { definitions: async () => terms.map(([term, meaning]) => ({ fields: { term, meaning } })) as unknown as Definitions };
}

test("2.14 · the project's standing delegations are the meaning of its library's definition whose term is \"Standing delegation\", and none when no definition has that term", async () => {
  const others = [
    ["Name field drop-off", "Asking for a name lost a third of visitors."],
    ["Standing delegations", "A near miss, in the plural."],
    ["Delegation", "Handing a call to someone else."],
  ] as const;

  assert.equal(await standingDelegations(libraryDefining(...others, ["Standing delegation", "1. Reversible engineering choices."], ["Built looks", "What the owner sees."])), "1. Reversible engineering choices.");
  assert.equal(await standingDelegations(libraryDefining(...others)), undefined);
  assert.equal(await standingDelegations(libraryDefining()), undefined);
});
