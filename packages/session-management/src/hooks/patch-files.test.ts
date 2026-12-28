import assert from "node:assert/strict";
import { test } from "node:test";

import { fc, propertyCheck } from "@storytree/property-checks";
import { patchEdits, patchFiles } from "./patch-files.js";

const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

test("3.82 patchEdits gives each Update File section of a patch as a list of its hunks, each with its lines as written with their markers, a wholly empty line as an empty context line, the text of its @@ line and whether *** End of File closed it, and still gives an Add File its text", () => {
  const one = patchEdits(patch("*** Update File: src/capability.json", "@@", " {", '-  "a": 1,', '+  "a": 2,', '   "b": 3'));
  assert.deepEqual(one, [{ path: "src/capability.json", sections: [[{ lines: [" {", '-  "a": 1,', '+  "a": 2,', '   "b": 3'] }]] }]);

  const several = patchEdits(patch("*** Update File: src/capability.json", "@@", " {", '+  "z": 0,', "", "@@   \"exceptions\": {  ", '   "c": 4', "-}", "+  }", "+}", "*** End of File", "*** Update File: src/capability.json", "@@", '+  "d": 5'));
  assert.deepEqual(several, [
    {
      path: "src/capability.json",
      sections: [
        [
          { lines: [" {", '+  "z": 0,', " "] },
          { lines: ['   "c": 4', "-}", "+  }", "+}"], under: '  "exceptions": {', endOfFile: true },
        ],
        [{ lines: ['+  "d": 5'] }],
      ],
    },
  ]);

  const mixed = patchEdits(patch("*** Add File: src/new.ts", "+export const a = 1;", "+export const b = 2;", "*** Update File: src/old.ts", "@@", "-export const c = 3;", "+export const c = 4;"));
  assert.deepEqual(mixed, [
    { path: "src/new.ts", text: "export const a = 1;\nexport const b = 2;\n" },
    { path: "src/old.ts", sections: [[{ lines: ["-export const c = 3;", "+export const c = 4;"] }]] },
  ]);
});

test("3.83 patchEdits gives a Delete File and a Move to each as an edit of that path alone, with no text and no hunks", () => {
  const edits = patchEdits(patch("*** Delete File: src/gone.ts", "*** Update File: src/old.ts", "*** Move to: src/new.ts"));
  assert.deepEqual(edits, [{ path: "src/gone.ts" }, { path: "src/old.ts" }, { path: "src/new.ts" }]);
});

test("3.84 patchEdits keeps an Update File's hunks when a Move to line comes between the file line and them, the moved path being an edit of its own with none", () => {
  const edits = patchEdits(patch("*** Update File: src/old.ts", "*** Move to: src/new.ts", "@@", "-export const a = 1;", "+export const a = 2;"));
  assert.deepEqual(edits, [
    { path: "src/old.ts", sections: [[{ lines: ["-export const a = 1;", "+export const a = 2;"] }]] },
    { path: "src/new.ts" },
  ]);
});

const WHITE_SPACE = ["\t", "\v", "\f", "\r", " ", "\u0085", "\u00a0", "\u1680", "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2007", "\u2008", "\u2009", "\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000"];

const spacing = fc.oneof(fc.constant(""), fc.array(fc.constantFrom(...WHITE_SPACE), { minLength: 1, maxLength: 3 }).map((all) => all.join("")));
const lookalike = fc.tuple(spacing, fc.constantFrom("Add File", "Update File", "Delete File", "Move to"), fc.nat(2)).map(([indent, marker, n]) => `${indent.replaceAll("\r", "")}*** ${marker}: src/f${n}.ts`);
const fileLines = fc.array(fc.option(lookalike, { nil: undefined, freq: 2 }), { maxLength: 2 });
const contextLines = fc.array(fc.oneof(fc.constant(""), fc.constant(undefined), lookalike), { maxLength: 3 });
const contextLine = (line: string) => (line === "" ? "" : ` ${line}`);
const atText = fc.oneof(lookalike, fc.constantFrom("b", '  "exceptions": {', "@@ b @@", "*** End of File"));
const atLine = fc.oneof(
  fc.tuple(atText, spacing).map(([under, trail]): { written: string; under?: string } => ({ written: `@@ ${under}${trail}`, under })),
  fc.tuple(fc.constantFrom("@@", "@@ "), spacing).map(([marker, blank]): { written: string; under?: string } => ({ written: `${marker}${blank}` })),
);
const hunk = fc.record({ at: fc.option(atLine, { nil: undefined }), before: contextLines, removed: fileLines, added: fileLines, after: contextLines, endOfFile: fc.option(spacing, { nil: undefined, freq: 2 }), skipped: fc.array(spacing, { maxLength: 2 }) }).filter((one) => one.removed.length + one.added.length > 0 && one.after.at(-1) !== "");
const fileName = fc.tuple(fc.constantFrom("", " "), fc.constantFrom("", " ", "\u2028", "\u2029"), fc.constantFrom("", "\ufeff"))
  .map(([lead, inner, end]) => (stem: string) => `${lead}src/${stem}${inner}.ts${end}`);
const droppedOne = fc.record({ at: fc.oneof(fc.constant(0), fc.nat(30)), char: fc.constantFrom("\t", "\r") });
const dropped = fc.oneof(fc.constant([]), fc.array(droppedOne, { minLength: 1, maxLength: 3 }));
const scattered = (path: string, all: readonly { at: number; char: string }[]) => all.reduce((written, { at, char }) => {
  const where = at % (written.length + 1);
  return `${written.slice(0, where)}${char}${written.slice(where)}`;
}, path);
const section = fc.record({
  file: fc.nat(2),
  kind: fc.constantFrom("add", "update", "delete", "move"),
  indent: spacing,
  trail: spacing,
  body: fileLines,
  hunks: fc.array(hunk, { minLength: 1, maxLength: 3 }),
  bareFirst: fc.boolean(),
  to: fileName,
  toTrail: spacing,
  dropped,
  toDropped: dropped,
});

type Hunk = { lines: string[]; under?: string; endOfFile?: true };
type Written = { path: string; body?: string[]; sections: Hunk[][] };

const codexPatches = fc.record({
  names: fc.tuple(fileName, fileName, fileName),
  sections: fc.array(section, { minLength: 1, maxLength: 5 }),
  begin: fc.tuple(spacing, spacing),
  end: fc.tuple(spacing, spacing),
  endings: fc.array(fc.constantFrom("\n", "\r\n"), { minLength: 1, maxLength: 6 }),
  closed: fc.boolean(),
}).map(({ names, sections, begin, end, endings, closed }) => {
  const files = new Map<string, Written>();
  const state = new Map<string, "added" | "updated" | "gone">();
  const lines: (string | string[])[] = [`${begin[0]}*** Begin Patch${begin[1]}`];
  let afterUpdate = false;
  let count = 0;
  const textOf = (given: (string | undefined)[]) => given.map((line) => line ?? `line ${count++}`);
  const fileAt = (path: string) => {
    const file: Written = files.get(path) ?? { path, sections: [] };
    files.set(path, file);
    return file;
  };

  sections.forEach((given, at) => {
    const path = names[given.file]!(`f${given.file}`);
    const was = state.get(path);
    const kind = was === "gone" ? "add" : was === "added" && given.kind !== "add" ? "update" : was === "updated" && given.kind === "delete" ? "update" : given.kind;
    const marker = kind === "add" ? "Add File" : kind === "delete" ? "Delete File" : "Update File";
    lines.push(`${afterUpdate ? "" : given.indent}*** ${marker}: ${scattered(path, given.dropped)}${given.trail}`);
    afterUpdate = kind === "update" || kind === "move";
    const file = fileAt(path);
    if (kind === "delete") {
      state.set(path, "gone");
    } else if (kind === "add") {
      file.body = textOf(given.body);
      file.sections = [];
      lines.push(file.body);
      state.set(path, "added");
    } else {
      if (kind === "move") {
        const to = given.to(`moved${at}`);
        lines.push(`*** Move to: ${scattered(to, given.toDropped)}${given.toTrail}`);
        fileAt(to);
        state.set(path, "gone");
      } else if (was !== "added") state.set(path, "updated");
      const hunks: Hunk[] = [];
      file.sections.push(hunks);
      given.hunks.forEach((one, index) => {
        const before = textOf(one.before);
        const removed = textOf(one.removed);
        const added = textOf(one.added);
        const after = textOf(one.after);
        if (one.at !== undefined) lines.push(one.at.written);
        else if (index > 0 || !given.bareFirst) lines.push("@@");
        lines.push(...before.map(contextLine), ...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`), ...after.map(contextLine));
        if (one.endOfFile !== undefined) {
          lines.push(`*** End of File${one.endOfFile}`);
          if (index < given.hunks.length - 1 || at === sections.length - 1) lines.push(...one.skipped);
        }
        file.body?.push(...before, ...removed, ...after);
        hunks.push({
          lines: [...before.map((line) => ` ${line}`), ...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`), ...after.map((line) => ` ${line}`)],
          ...(one.at?.under === undefined ? {} : { under: one.at.under }),
          ...(one.endOfFile === undefined ? {} : { endOfFile: true as const }),
        });
      });
    }
  });

  lines.push(`${end[0]}*** End Patch${end[1]}`);
  const written = lines.flatMap((line) => (typeof line === "string" ? [line] : line.map((text) => `+${text}`)));
  const patch = written.map((line, index) => (index === written.length - 1 && !closed ? line : `${line}${endings[index % endings.length]}`)).join("");
  const edits = [...files.values()].map(({ path, body, sections: updated }) => ({
    path,
    ...(body === undefined ? {} : { text: body.map((line) => `${line}\n`).join("") }),
    ...(updated.length === 0 ? {} : { sections: updated }),
  }));
  return { patch, edits };
});

test("3.91 · patchEdits reads a random patch in the forms Codex accepts as it was written, each file once at its path in first-seen order with the last Add File's text and, one list per Update File section after it, that section's hunks, their lines as written, the text of each @@ line without its trailing White_Space and none when blank, and endOfFile only when *** End of File closed it, a wholly empty line inside a hunk read as an empty context line, a hunk closed by *** End of File followed by the section's later hunks, the empty or White_Space-only lines after *** End of File and before the next @@ or *** End Patch belonging to no hunk, an indented file line inside an Update File section naming no file, every tab and carriage return in a path, at its start or inside it, dropped from the name, and patchFiles gives those paths (escape_851e2d4506e5)", async (t) => {
  await propertyCheck(t, { why: { pattern: "escape_851e2d4506e5" }, runs: 300 }, fc.property(codexPatches, ({ patch, edits }) => {
    assert.deepEqual(patchEdits(patch), edits, JSON.stringify(patch));
    assert.deepEqual(patchFiles(patch), edits.map((edit) => edit.path), JSON.stringify(patch));
  }));
});
