import assert from "node:assert/strict";
import { test } from "node:test";

import { patchEdits } from "./patch-files.js";

const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

test("3.82 patchEdits turns each hunk of a patch's Update File into a replacement, its context and removed lines the old_string and its context and added lines the new_string, joined by newlines with the leading marker dropped, and still gives an Add File its text", () => {
  const one = patchEdits(patch("*** Update File: src/capability.json", "@@", " {", '-  "a": 1,', '+  "a": 2,', '   "b": 3'));
  assert.deepEqual(one, [{ path: "src/capability.json", replacements: [{ old_string: '{\n  "a": 1,\n  "b": 3', new_string: '{\n  "a": 2,\n  "b": 3' }] }]);

  const several = patchEdits(patch("*** Update File: src/capability.json", "@@", " {", '+  "z": 0,', '   "b": 3,', "@@", '   "c": 4', "-}", "+  }", "+}"));
  assert.deepEqual(several, [
    {
      path: "src/capability.json",
      replacements: [
        { old_string: '{\n  "b": 3,', new_string: '{\n  "z": 0,\n  "b": 3,' },
        { old_string: '  "c": 4\n}', new_string: '  "c": 4\n  }\n}' },
      ],
    },
  ]);

  const mixed = patchEdits(patch("*** Add File: src/new.ts", "+export const a = 1;", "+export const b = 2;", "*** Update File: src/old.ts", "@@", "-export const c = 3;", "+export const c = 4;"));
  assert.deepEqual(mixed, [
    { path: "src/new.ts", text: "export const a = 1;\nexport const b = 2;\n" },
    { path: "src/old.ts", replacements: [{ old_string: "export const c = 3;", new_string: "export const c = 4;" }] },
  ]);
});

test("3.83 patchEdits gives a Delete File and a Move to each as an edit of that path alone, with no text and no replacements", () => {
  const edits = patchEdits(patch("*** Delete File: src/gone.ts", "*** Update File: src/old.ts", "*** Move to: src/new.ts"));
  assert.deepEqual(edits, [{ path: "src/gone.ts" }, { path: "src/old.ts" }, { path: "src/new.ts" }]);
});

test("3.84 patchEdits keeps an Update File's replacements when a Move to line comes between the file line and its hunks, the moved path being an edit of its own with none", () => {
  const edits = patchEdits(patch("*** Update File: src/old.ts", "*** Move to: src/new.ts", "@@", "-export const a = 1;", "+export const a = 2;"));
  assert.deepEqual(edits, [
    { path: "src/old.ts", replacements: [{ old_string: "export const a = 1;", new_string: "export const a = 2;" }] },
    { path: "src/new.ts" },
  ]);
});
