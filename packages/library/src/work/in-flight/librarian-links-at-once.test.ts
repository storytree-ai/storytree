import assert from "node:assert/strict";
import { test } from "node:test";

import type { Library } from "../../index.js";
import { withLibrary } from "../../testing/pg.js";
import { decision, linkedTogether, research, type Target } from "../../librarian/testing/at-once.js";

async function arcFor(library: Library) {
  return library.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
}

const SOURCES: readonly { readonly kind: string; readonly from: (library: Library) => Promise<string>; readonly target: Target }[] = [
  {
    kind: "question",
    target: decision,
    from: async (library) => (await library.raiseQuestion({ arc: (await arcFor(library)).id, title: "Which mailer?", stakes: "Cost", statement: "Mailgun or SES?", context: "Both work", options: "Mailgun; SES" })).id,
  },
  { kind: "arc", target: research, from: async (library) => (await arcFor(library)).id },
  { kind: "increment", target: research, from: async (library) => (await library.addIncrement({ arc: (await arcFor(library)).id, title: "Address form", objective: "Build it", body: "Red then green" })).id },
];

for (const { kind, from, target } of SOURCES) {
  test(`35.15 · links made together from one ${kind} by separate library instances are all on it, the link made twice stored once`, async () => {
    await withLibrary(async (library) => {
      const { stored, targets } = await linkedTogether(library, await from(library), target);
      assert.deepEqual([...stored].sort(), [...targets].sort());
    });
  });
}
