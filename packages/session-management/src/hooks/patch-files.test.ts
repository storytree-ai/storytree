import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { fc, propertyCheck } from "@storytree/property-checks";
import { editIn } from "./edit-gate.js";
import { patchEdits, patchFiles } from "./patch-files.js";

const patch = (...lines: string[]) => ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");

test("3.91 · patchEdits gives each Update File section of a patch as a list of its hunks, each with its lines as written with their markers, a wholly empty line as an empty context line, the text of its @@ line and whether *** End of File closed it, and still gives an Add File its text", () => {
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

test("3.91 · patchEdits gives a Delete File as an edit of that path alone, even after earlier Update File sections or an Add File of it, and so too a file moved onto itself, spelled differently, and a Move to with no Update File section open, first in the patch or after an Add File", () => {
  const edits = patchEdits(patch(
    "*** Delete File: src/gone.ts",
    "*** Update File: src/updated.ts", "@@", "+1", "*** Delete File: src/updated.ts",
    "*** Add File: src/added.ts", "+a", "*** Delete File: src/added.ts",
    "*** Update File: src/self.ts", "*** Move to: ./src/self.ts", "@@", "+1",
  ));
  assert.deepEqual(edits, [{ path: "src/gone.ts" }, { path: "src/updated.ts" }, { path: "src/added.ts" }, { path: "src/self.ts" }]);
  const unopened = patchEdits(patch("*** Move to: src/first.ts", "*** Add File: src/added.ts", "+a", "*** Move to: src/after.ts"));
  assert.deepEqual(unopened, [{ path: "src/first.ts" }, { path: "src/added.ts", text: "a\n" }, { path: "src/after.ts" }]);
});

test("3.91 · patchEdits gives a Move to as an edit of the new path saying what stands there, through a chain of moves: the path on disk its text starts from, in its first spelling, or an added file's text, with every section's hunks that text has had and nothing of what stood there before, the old path being an edit of its path alone until it is added again", () => {
  const edits = patchEdits(patch(
    "*** Update File: ./src/a.ts", "@@", "+1",
    "*** Update File: src/b.ts", "@@", "+dropped",
    "*** Update File: src/a.ts", "*** Move to: src/b.ts", "@@", "-2", "+3",
    "*** Update File: src/b.ts", "*** Move to: src/c.ts", "@@", "+4",
    "*** Add File: src/a.ts", "+new",
    "*** Add File: src/d.ts", "+d",
    "*** Update File: src/d.ts", "*** Move to: src/e.ts", "@@", "+5",
  ));
  assert.deepEqual(edits, [
    { path: "./src/a.ts", text: "new\n" },
    { path: "src/b.ts" },
    { path: "src/c.ts", from: "./src/a.ts", sections: [[{ lines: ["+1"] }], [{ lines: ["-2", "+3"] }], [{ lines: ["+4"] }]] },
    { path: "src/d.ts" },
    { path: "src/e.ts", text: "d\n", sections: [[{ lines: ["+5"] }]] },
  ]);
});

test("3.91 · patchEdits reads paths against the folder it is given, so a file spelled relative to it, absolute under it and through ./ or .. is one edit at its first spelling, its sections in patch order, an Add File's text kept and its earlier hunks dropped across spellings, while a path to another file stays its own edit", () => {
  const folder = path.resolve(path.sep, "work", "session");
  const one = patchEdits(patch(
    "*** Update File: src/capability.json", "@@", "+1",
    "*** Update File: src/notes.json", "@@", "+dropped",
    `*** Update File: ${path.join(folder, "src", "capability.json")}`, "@@", "+2",
    `*** Add File: ${path.join(folder, "src", "notes.json")}`, "+{",
    "*** Update File: ./src/../src/capability.json", "@@", "+3",
    "*** Update File: gone/../src/notes.json", "@@", "+4",
    "*** Delete File: src/../capability.json",
  ), folder);
  assert.deepEqual(one, [
    { path: "src/capability.json", sections: [[{ lines: ["+1"] }], [{ lines: ["+2"] }], [{ lines: ["+3"] }]] },
    { path: "src/notes.json", text: "{\n", sections: [[{ lines: ["+4"] }]] },
    { path: "src/../capability.json" },
  ]);
});

test("3.91 · the edit gate's door reads a Codex apply_patch and a Cursor ApplyPatch against the session's folder, so a file spelled both relative to it and absolute under it is one edit with both sections", () => {
  const folder = path.resolve(path.sep, "work", "session");
  const command = patch("*** Update File: src/capability.json", "@@", "+1", `*** Update File: ${path.join(folder, "src", "capability.json")}`, "@@", "+2");
  const files = [{ path: "src/capability.json", sections: [[{ lines: ["+1"] }], [{ lines: ["+2"] }]] }];
  assert.deepEqual(editIn("codex", { hook_event_name: "PreToolUse", session_id: "s", cwd: folder, tool_name: "apply_patch", tool_input: { command } })?.files, files, "Codex's apply_patch");
  assert.deepEqual(editIn("cursor", { hook_event_name: "preToolUse", session_id: "s", cwd: folder, tool_name: "ApplyPatch", tool_input: command })?.files, files, "Cursor's ApplyPatch");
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
const SESSION_FOLDER = "/work/session";
const spelling = fc.constantFrom<((name: string) => string)[]>(
  (name) => name,
  (name) => `./${name}`,
  (name) => name.replace("/", "/./"),
  (name) => name.replace("/", "//"),
  (name) => `gone/../${name}`,
  (name) => `${SESSION_FOLDER}/${name}`,
);
const section = fc.record({
  file: fc.nat(3),
  to: fc.nat(3),
  spelled: spelling,
  toSpelled: spelling,
  kind: fc.constantFrom("add", "update", "delete", "move"),
  indent: spacing,
  trail: spacing,
  body: fileLines,
  hunks: fc.array(hunk, { minLength: 1, maxLength: 3 }),
  bareFirst: fc.boolean(),
  toTrail: spacing,
  dropped,
  toDropped: dropped,
});

type Hunk = { lines: string[]; under?: string; endOfFile?: true };
type Written = { path: string; body?: string[] | undefined; from?: string | undefined; sections: Hunk[][]; gone?: boolean };

const codexPatches = fc.record({
  names: fc.tuple(fileName, fileName, fileName, fileName),
  sections: fc.array(section, { minLength: 1, maxLength: 6 }),
  begin: fc.tuple(spacing, spacing),
  end: fc.tuple(spacing, spacing),
  endings: fc.array(fc.constantFrom("\n", "\r\n"), { minLength: 1, maxLength: 6 }),
  closed: fc.boolean(),
}).map(({ names, sections, begin, end, endings, closed }) => {
  const files = new Map<string, Written>();
  const lines: (string | string[])[] = [`${begin[0]}*** Begin Patch${begin[1]}`];
  let afterUpdate = false;
  let count = 0;
  const textOf = (given: (string | undefined)[]) => given.map((line) => line ?? `line ${count++}`);
  const fileAt = (name: string, spelled = name) => {
    const file: Written = files.get(name) ?? { path: spelled, sections: [] };
    files.set(name, file);
    return file;
  };
  const emptied = (file: Written) => Object.assign(file, { body: undefined, from: undefined, sections: [], gone: true });

  sections.forEach((given, at) => {
    const path = names[given.file]!(`f${given.file}`);
    const spelled = given.spelled(path);
    const file = fileAt(path, spelled);
    const kind = file.gone ? "add" : given.kind;
    const marker = kind === "add" ? "Add File" : kind === "delete" ? "Delete File" : "Update File";
    lines.push(`${afterUpdate ? "" : given.indent}*** ${marker}: ${scattered(spelled, given.dropped)}${given.trail}`);
    afterUpdate = kind === "update" || kind === "move";
    if (kind === "delete") {
      emptied(file);
    } else if (kind === "add") {
      const body = textOf(given.body);
      Object.assign(file, { body, from: undefined, sections: [], gone: false });
      lines.push(body);
    } else {
      const { body } = file;
      const hunks: Hunk[] = [];
      if (kind === "move") {
        const to = names[given.to]!(`f${given.to}`);
        const toSpelled = given.toSpelled(to);
        lines.push(`*** Move to: ${scattered(toSpelled, given.toDropped)}${given.toTrail}`);
        const target = fileAt(to, toSpelled);
        const moved = { body, from: body === undefined ? (file.from ?? file.path) : undefined, sections: [...file.sections, hunks], gone: false };
        emptied(file);
        if (target !== file) Object.assign(target, moved);
      } else file.sections.push(hunks);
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
        body?.push(...before, ...removed, ...after);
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
  const edits = [...files.values()].map(({ path, body, from, sections: updated }) => ({
    path,
    ...(body === undefined ? {} : { text: body.map((line) => `${line}\n`).join("") }),
    ...(from === undefined ? {} : { from }),
    ...(updated.length === 0 ? {} : { sections: updated }),
  }));
  return { patch, edits };
});

test("3.91 · patchEdits reads a random patch in the forms Codex accepts as it was written, each file once however its sections spell its path (through ./, // or .., or absolute under the folder), at its first spelling in first-seen order, with the last Add File's text and, one list per Update File section after it, that section's hunks, their lines as written, the text of each @@ line without its trailing White_Space and none when blank, and endOfFile only when *** End of File closed it, a wholly empty line inside a hunk read as an empty context line, a hunk closed by *** End of File followed by the section's later hunks, the empty or White_Space-only lines after *** End of File and before the next @@ or *** End Patch belonging to no hunk, an indented file line inside an Update File section naming no file, every tab and carriage return in a path, at its start or inside it, dropped from the name, a Move to (plain, onto an earlier section's path or its own, chained, of an added file, then updated, deleted, added over or moved again) leaving at the new path the from or text and every section of the file moved and at the old path nothing but the path, and patchFiles gives those paths (escape_851e2d4506e5)", async (t) => {
  await propertyCheck(t, { why: { pattern: "escape_851e2d4506e5" }, runs: 300 }, fc.property(codexPatches, ({ patch, edits }) => {
    assert.deepEqual(patchEdits(patch, SESSION_FOLDER), edits, JSON.stringify(patch));
    assert.deepEqual(patchFiles(patch, SESSION_FOLDER), edits.map((edit) => edit.path), JSON.stringify(patch));
  }));
});
