import assert from "node:assert/strict";
import { test } from "node:test";

import { fc, propertyCheck } from "@storytree/property-checks";
import { patchEdits, patchFiles } from "./patch-files.js";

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

const WHITE_SPACE = ["\t", "\v", "\f", "\r", " ", "\u0085", "\u00a0", "\u1680", "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006", "\u2007", "\u2008", "\u2009", "\u200a", "\u2028", "\u2029", "\u202f", "\u205f", "\u3000"];

const spacing = fc.oneof(fc.constant(""), fc.array(fc.constantFrom(...WHITE_SPACE), { minLength: 1, maxLength: 3 }).map((all) => all.join("")));
const lookalike = fc.tuple(spacing, fc.constantFrom("Add File", "Update File", "Delete File", "Move to"), fc.nat(2)).map(([indent, marker, n]) => `${indent.replaceAll("\r", "")}*** ${marker}: src/f${n}.ts`);
const fileLines = fc.array(fc.option(lookalike, { nil: undefined, freq: 2 }), { maxLength: 2 });
const contextLines = fc.array(fc.oneof(fc.constant(""), fc.constant(undefined), lookalike), { maxLength: 3 });
const contextLine = (line: string) => (line === "" ? "" : ` ${line}`);
const hunk = fc.record({ before: contextLines, removed: fileLines, added: fileLines, after: contextLines, endOfFile: fc.option(spacing, { nil: undefined, freq: 2 }), skipped: fc.array(spacing, { maxLength: 2 }) }).filter((one) => one.removed.length + one.added.length > 0 && one.after.at(-1) !== "");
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

type Written = { path: string; body?: string[]; replacements: { old_string: string; new_string: string }[] };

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
    const file = files.get(path) ?? { path, replacements: [] };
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
      file.replacements = [];
      lines.push(file.body);
      state.set(path, "added");
    } else {
      if (kind === "move") {
        const to = given.to(`moved${at}`);
        lines.push(`*** Move to: ${scattered(to, given.toDropped)}${given.toTrail}`);
        fileAt(to);
        state.set(path, "gone");
      } else if (was !== "added") state.set(path, "updated");
      given.hunks.forEach((one, index) => {
        const before = textOf(one.before);
        const removed = textOf(one.removed);
        const added = textOf(one.added);
        const after = textOf(one.after);
        if (index > 0 || !given.bareFirst) lines.push("@@");
        lines.push(...before.map(contextLine), ...removed.map((line) => `-${line}`), ...added.map((line) => `+${line}`), ...after.map(contextLine));
        if (one.endOfFile !== undefined) {
          lines.push(`*** End of File${one.endOfFile}`);
          if (index < given.hunks.length - 1 || at === sections.length - 1) lines.push(...one.skipped);
        }
        const old = [...before, ...removed, ...after];
        file.body?.push(...old);
        file.replacements.push({ old_string: old.join("\n"), new_string: [...before, ...added, ...after].join("\n") });
      });
    }
  });

  lines.push(`${end[0]}*** End Patch${end[1]}`);
  const written = lines.flatMap((line) => (typeof line === "string" ? [line] : line.map((text) => `+${text}`)));
  const patch = written.map((line, index) => (index === written.length - 1 && !closed ? line : `${line}${endings[index % endings.length]}`)).join("");
  const edits = [...files.values()].map(({ path, body, replacements }) => ({
    path,
    ...(body === undefined ? {} : { text: body.map((line) => `${line}\n`).join("") }),
    ...(replacements.length === 0 ? {} : { replacements }),
  }));
  return { patch, edits };
});

test("3.91 · patchEdits reads a random patch in the forms Codex accepts as it was written, each file once at its path in first-seen order with the last Add File's text and the Update File hunks after it, a wholly empty line inside a hunk read as an empty context line, a hunk closed by *** End of File followed by the section's later hunks, the empty or White_Space-only lines after *** End of File and before the next @@ or *** End Patch belonging to no hunk, an indented file line inside an Update File section naming no file, every tab and carriage return in a path, at its start or inside it, dropped from the name, and patchFiles gives those paths (escape_851e2d4506e5)", async (t) => {
  await propertyCheck(t, { why: { pattern: "escape_851e2d4506e5" }, runs: 300 }, fc.property(codexPatches, ({ patch, edits }) => {
    assert.deepEqual(patchEdits(patch), edits, JSON.stringify(patch));
    assert.deepEqual(patchFiles(patch), edits.map((edit) => edit.path), JSON.stringify(patch));
  }));
});
