import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { EXCEPTIONS_RECORD, LIMITS, lengthWarnings, parseExceptions } from "./length-rule.mjs";

const steps = (count, indent) => Array.from({ length: count }, (_, i) => `${indent}step${i}();`);
const fn = (name, length) => [`export function ${name}() {`, ...steps(length - 2, "  "), "}"];
const method = (name, length) => [`  ${name}() {`, ...steps(length - 2, "    "), "  },"];
const objectOf = (id, ...methods) => [`export const ${id} = {`, ...methods.flat(), "};"];
const consts = (count, from = 0) => Array.from({ length: count }, (_, i) => `export const v${from + i} = ${from + i};`);
const text = (...blocks) => `${blocks.flat().join("\n")}\n`;

function spaced(name, code) {
  const body = steps(code - 2, "  ").flatMap((line, i) => (i % 8 === 0 ? [line, "", "  // a note, not code", "  /* nor this */"] : [line]));
  return [`export function ${name}() {`, ...body, "}"];
}

function lineOf(source, marker, nth = 1) {
  let seen = 0;
  const lines = source.split("\n");
  for (let i = 0; i < lines.length; i++) if (lines[i] === marker && ++seen === nth) return i + 1;
  throw new Error(`${marker} not in the fixture`);
}

function tree(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "length-rule-"));
  t.after(() => removeTemp(root));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), body);
  }
  return root;
}

const none = async () => ({ entries: [] });

function assertAdvice(warning) {
  assert.match(warning, /decompos/i, warning);
  assert.ok(warning.includes(EXCEPTIONS_RECORD), warning);
}

test("14.9 · the length rule's limits are 80 lines for a function and 600 for a file, and its exceptions list is guardrail_1ed26ae185d5", () => {
  assert.deepEqual(LIMITS, { function: 80, file: 600 });
  assert.equal(EXCEPTIONS_RECORD, "guardrail_1ed26ae185d5");
});

test("14.9 · a function a change adds past 80 non-blank, non-comment lines is warned on with its path, line, name, length and limit and the decompose-or-justify advice; one at 80 is not", async (t) => {
  const fresh = text(fn("big", 81), fn("edge", 80), spaced("roomy", 80), spaced("crowded", 81));
  const root = tree(t, { "packages/x/src/fresh.mjs": fresh });
  const warnings = await lengthWarnings(root, { changed: ["packages/x/src/fresh.mjs", "packages/x/src/deleted.mjs"], base: () => undefined, exceptions: none });

  assert.equal(warnings.length, 2, warnings.join("\n"));
  const big = warnings.find((warning) => /\bbig\b/.test(warning));
  const crowded = warnings.find((warning) => /\bcrowded\b/.test(warning));
  assert.ok(big && crowded, warnings.join("\n"));
  assert.match(big, new RegExp(`packages/x/src/fresh\\.mjs:${lineOf(fresh, "export function big() {")} big\\b`), big);
  assert.match(big, /\b81\b/, big);
  assert.match(big, /\b80\b/, big);
  assertAdvice(big);
  assert.match(crowded, new RegExp(`packages/x/src/fresh\\.mjs:${lineOf(fresh, "export function crowded() {")} crowded\\b`), crowded);
  assert.match(crowded, /\b81\b/, crowded);
  assertAdvice(crowded);
  assert.ok(!warnings.some((warning) => /\b(?:edge|roomy)\b/.test(warning)), warnings.join("\n"));
});

test("14.9 · a function already past 80 is warned on only when the change grows it, pairing the k-th function of a name in head with the k-th on base; one the change leaves or shrinks is not", async (t) => {
  const before = text(fn("grown", 81), fn("steady", 85), fn("shrunk", 90), fn("crossed", 70), objectOf("first", method("dup", 90)));
  const after = text(fn("inserted", 5), fn("grown", 82), fn("steady", 85), fn("shrunk", 84), fn("crossed", 81), objectOf("first", method("dup", 90)), objectOf("second", method("dup", 85)));
  const root = tree(t, { "packages/x/src/grow.mjs": after });
  const warnings = await lengthWarnings(root, { changed: ["packages/x/src/grow.mjs"], base: (file) => (file === "packages/x/src/grow.mjs" ? before : undefined), exceptions: none });

  assert.equal(warnings.length, 3, warnings.join("\n"));
  const named = (name, line) => warnings.find((warning) => warning.includes(`packages/x/src/grow.mjs:${line} ${name}`));
  const grown = named("grown", lineOf(after, "export function grown() {"));
  const crossed = named("crossed", lineOf(after, "export function crossed() {"));
  const dup = named("dup", lineOf(after, "  dup() {", 2));
  assert.ok(grown && crossed && dup, warnings.join("\n"));
  assert.match(grown, /\b82\b/, grown);
  assert.match(crossed, /\b81\b/, crossed);
  assert.match(dup, /\b85\b/, dup);
  for (const warning of warnings) assertAdvice(warning);
});

test("14.9 · with three same-named functions on base of different lengths, the k-th in head pairs with the k-th on base: only the third, grown from 90 to 91, is warned on", async (t) => {
  const before = text(objectOf("first", method("dup", 85)), objectOf("second", method("dup", 95)), objectOf("third", method("dup", 90)));
  const after = text(objectOf("first", method("dup", 85)), objectOf("second", method("dup", 95)), objectOf("third", method("dup", 91)));
  const root = tree(t, { "packages/x/src/dups.mjs": after });
  const warnings = await lengthWarnings(root, { changed: ["packages/x/src/dups.mjs"], base: () => before, exceptions: none });

  assert.equal(warnings.length, 1, warnings.join("\n"));
  assert.ok(warnings[0].includes(`packages/x/src/dups.mjs:${lineOf(after, "  dup() {", 3)} dup`), warnings[0]);
  assert.match(warnings[0], /\b91\b/, warnings[0]);
});

test("14.9 · a source or test file a change adds past 600 lines, or grows while past it, is warned on with its path, length and limit; a file at 600, left or shrunk past it, or one code measures does not read is not", async (t) => {
  const root = tree(t, {
    "packages/x/src/long.mjs": text(consts(601)),
    "packages/x/src/full.mjs": text(consts(300), Array(40).fill(""), consts(300, 300)),
    "packages/x/src/kept.mjs": text(consts(649), "export const changed = 1;"),
    "packages/x/src/grew.mjs": text(consts(611)),
    "packages/x/src/cut.mjs": text(consts(640)),
    "packages/x/src/big.test.mjs": text(consts(601)),
    "packages/x/src/types.d.ts": text(Array.from({ length: 700 }, (_, i) => `export declare const d${i}: number;`)),
    "docs/notes.md": text(Array.from({ length: 700 }, (_, i) => `line ${i}`)),
  });
  const before = { "packages/x/src/kept.mjs": text(consts(650)), "packages/x/src/grew.mjs": text(consts(610)), "packages/x/src/cut.mjs": text(consts(700)) };
  const changed = ["packages/x/src/long.mjs", "packages/x/src/full.mjs", "packages/x/src/kept.mjs", "packages/x/src/grew.mjs", "packages/x/src/cut.mjs", "packages/x/src/big.test.mjs", "packages/x/src/types.d.ts", "docs/notes.md"];
  const warnings = await lengthWarnings(root, { changed, base: (file) => before[file], exceptions: none });

  assert.equal(warnings.length, 3, warnings.join("\n"));
  for (const [file, length] of [["packages/x/src/long.mjs", 601], ["packages/x/src/grew.mjs", 611], ["packages/x/src/big.test.mjs", 601]]) {
    const warning = warnings.find((one) => one.includes(file));
    assert.ok(warning, `${file} not warned on:\n${warnings.join("\n")}`);
    assert.ok(!/^:\d/.test(warning.slice(warning.indexOf(file) + file.length)), warning);
    assert.match(warning, new RegExp(`\\b${length}\\b`), warning);
    assert.match(warning, /\b600\b/, warning);
    assertAdvice(warning);
  }
});

test("14.10 · parseExceptions reads each '- <path>: <why>' and '- <path>#<function>: <why>' line of the guardrail's rule text and ignores every other line", () => {
  const rule = [
    "Pieces the length rule does not warn on (ADR-1419):",
    "",
    "- packages/plan/src/work-model.ts: one table of every record kind, read top to bottom",
    "- packages/x/src/suite.mjs#transactionsBehaviourSuite: it reads: one scenario per step",
    "- packages/x/src/store.ts#Store.read: a single dispatch over every kind",
    "* packages/y/src/star.mjs: not a dash bullet",
    "- no colon on this line",
  ].join("\n");
  const entries = parseExceptions(rule).map(({ path: file, name, justification }) => [file, name, justification]);
  assert.deepEqual(entries, [
    ["packages/plan/src/work-model.ts", undefined, "one table of every record kind, read top to bottom"],
    ["packages/x/src/suite.mjs", "transactionsBehaviourSuite", "it reads: one scenario per step"],
    ["packages/x/src/store.ts", "Store.read", "a single dispatch over every kind"],
  ]);
});

function listedTree(t) {
  return tree(t, {
    "packages/x/src/listed.mjs": text(consts(601)),
    "packages/x/src/plain.mjs": text(consts(601)),
    "packages/x/src/fns.mjs": text(fn("big", 81), fn("huge", 85)),
    "packages/x/src/other.mjs": text(fn("big", 81)),
  });
}
const listedChanged = ["packages/x/src/listed.mjs", "packages/x/src/plain.mjs", "packages/x/src/fns.mjs", "packages/x/src/other.mjs"];
const listedEntries = [
  { path: "packages/x/src/listed.mjs", name: undefined, justification: "one table of constants, read top to bottom" },
  { path: "packages/x/src/fns.mjs", name: "big", justification: "a single dispatch over every kind" },
];

test("14.10 · a file or function the exceptions list names is not warned on, while an unlisted piece, even one of the same name in another file, still is", async (t) => {
  const root = listedTree(t);
  const warnings = await lengthWarnings(root, { changed: listedChanged, base: () => undefined, exceptions: async () => ({ entries: listedEntries }) });

  assert.equal(warnings.length, 3, warnings.join("\n"));
  assert.ok(warnings.some((warning) => warning.includes("packages/x/src/plain.mjs")), warnings.join("\n"));
  assert.ok(warnings.some((warning) => /packages\/x\/src\/fns\.mjs:\d+ huge\b/.test(warning)), warnings.join("\n"));
  assert.ok(warnings.some((warning) => /packages\/x\/src\/other\.mjs:1 big\b/.test(warning)), warnings.join("\n"));
  assert.ok(!warnings.some((warning) => warning.includes("packages/x/src/listed.mjs") || /packages\/x\/src\/fns\.mjs:1 big\b/.test(warning)), warnings.join("\n"));
});

test("14.10 · where the exceptions list cannot be read the rule says so once, with why, and warns on every piece as if none were listed", async (t) => {
  const root = listedTree(t);
  const why = "no library is set on this computer";
  const warnings = await lengthWarnings(root, { changed: listedChanged, base: () => undefined, exceptions: async () => ({ unread: why }) });

  const unread = warnings.filter((warning) => warning.includes(why));
  assert.equal(unread.length, 1, warnings.join("\n"));
  assert.match(unread[0], /exceptions list/i, unread[0]);
  assert.match(unread[0], /could not/i, unread[0]);
  assert.equal(warnings.length, 6, warnings.join("\n"));
  for (const piece of [/packages\/x\/src\/listed\.mjs/, /packages\/x\/src\/plain\.mjs/, /packages\/x\/src\/fns\.mjs:1 big\b/, /packages\/x\/src\/fns\.mjs:\d+ huge\b/, /packages\/x\/src\/other\.mjs:1 big\b/]) {
    assert.ok(warnings.some((warning) => piece.test(warning)), `${piece} not warned on:\n${warnings.join("\n")}`);
  }
});

test("14.11 · every exceptions-list entry whose file is gone, whose function is gone, or whose piece is at or under its limit is reported stale, to be dropped, even with no file changed", async (t) => {
  const root = tree(t, {
    "packages/x/src/a.mjs": text(fn("big", 81), fn("small", 80)),
    "packages/x/src/long.mjs": text(consts(601)),
    "packages/x/src/full.mjs": text(consts(600)),
  });
  const entry = (file, name) => ({ path: file, name, justification: "kept on purpose" });
  const entries = [entry("packages/x/src/gone.mjs"), entry("packages/x/src/a.mjs", "missing"), entry("packages/x/src/full.mjs"), entry("packages/x/src/a.mjs", "small"), entry("packages/x/src/a.mjs", "big"), entry("packages/x/src/long.mjs")];
  const warnings = await lengthWarnings(root, { changed: [], base: () => undefined, exceptions: async () => ({ entries }) });

  assert.equal(warnings.length, 4, warnings.join("\n"));
  for (const named of ["packages/x/src/gone.mjs", "packages/x/src/a.mjs#missing", "packages/x/src/full.mjs", "packages/x/src/a.mjs#small"]) {
    const warning = warnings.find((one) => one.includes(named));
    assert.ok(warning, `${named} not reported stale:\n${warnings.join("\n")}`);
    assert.match(warning, /stale/i, warning);
    assert.match(warning, /drop/i, warning);
  }
  assert.ok(!warnings.some((warning) => warning.includes("packages/x/src/a.mjs#big") || warning.includes("packages/x/src/long.mjs")), warnings.join("\n"));
});

test("14.9 · only story code under packages/ and apps/ is measured: the same long file and function under docs/, docs/design, scripts/, the root, docs/packages/ or apps-old/ gets no length warning", async (t) => {
  const long = text(fn("big", 81), consts(520));
  const story = ["packages/p/src/long.mjs", "apps/desktop/src/long.mjs"];
  const elsewhere = ["docs/long.mjs", "docs/design/capability-tree-3d/a-stone/main.js", "scripts/long.mjs", "build.mjs", "docs/packages/long.mjs", "apps-old/long.mjs"];
  const root = tree(t, Object.fromEntries([...story, ...elsewhere].map((file) => [file, long])));
  const warnings = await lengthWarnings(root, { changed: [...elsewhere, ...story], base: () => undefined, exceptions: none });

  assert.deepEqual(
    warnings.map((warning) => warning.split(": decompose")[0]),
    [
      "packages/p/src/long.mjs is 601 lines, past the 600-line limit for a file",
      "packages/p/src/long.mjs:1 big is 81 lines, past the 80-line limit for a function",
      "apps/desktop/src/long.mjs is 601 lines, past the 600-line limit for a file",
      "apps/desktop/src/long.mjs:1 big is 81 lines, past the 80-line limit for a function",
    ],
    warnings.join("\n"),
  );
});

const callbacks = (callee, length) => [`${callee}("case", () => {`, ...steps(length - 2, "  "), "});"];
const anonymous = (length) => ["export default function () {", ...steps(length - 2, "  "), "}"];

test("14.10 · parseExceptions reads a function entry's name as everything between '#' and the first ': ', so '<callback of test>' and '<anonymous>' are names, spaces and all", () => {
  const rule = [
    "- packages/x/src/a.test.mjs#<callback of test>: one scenario per step",
    "- packages/x/src/b.mjs#<anonymous>: a single dispatch: read top to bottom",
    "- packages/x/src/c.mjs#<callback of withProject>: kept whole",
  ].join("\n");
  const entries = parseExceptions(rule).map(({ path: file, name, justification }) => [file, name, justification]);
  assert.deepEqual(entries, [
    ["packages/x/src/a.test.mjs", "<callback of test>", "one scenario per step"],
    ["packages/x/src/b.mjs", "<anonymous>", "a single dispatch: read top to bottom"],
    ["packages/x/src/c.mjs", "<callback of withProject>", "kept whole"],
  ]);
});

test("14.10 · an exceptions-list line naming '<callback of test>' or '<anonymous>' silences that long anonymous function, while an unlisted '<callback of beforeEach>' in the same file is still warned on", async (t) => {
  const testFile = text(callbacks("test", 85), callbacks("beforeEach", 82));
  const root = tree(t, { "packages/x/src/a.test.mjs": testFile, "packages/x/src/b.mjs": text(anonymous(90)) });
  const rule = ["- packages/x/src/a.test.mjs#<callback of test>: one scenario per step", "- packages/x/src/b.mjs#<anonymous>: a single dispatch"].join("\n");
  const warnings = await lengthWarnings(root, {
    changed: ["packages/x/src/a.test.mjs", "packages/x/src/b.mjs"],
    base: () => undefined,
    exceptions: async () => ({ entries: parseExceptions(rule) }),
  });

  assert.equal(warnings.length, 1, warnings.join("\n"));
  assert.ok(warnings[0].startsWith(`packages/x/src/a.test.mjs:${lineOf(testFile, 'beforeEach("case", () => {')} <callback of beforeEach> is 82 lines, past the 80-line limit for a function`), warnings[0]);
});

test("14.11 · an exceptions-list entry for '<callback of test>' whose callback is at 80 lines is reported stale, to be dropped, while one for '<anonymous>' still past 80 is not", async (t) => {
  const root = tree(t, { "packages/x/src/a.test.mjs": text(callbacks("test", 80)), "packages/x/src/b.mjs": text(anonymous(81)) });
  const rule = ["- packages/x/src/a.test.mjs#<callback of test>: one scenario per step", "- packages/x/src/b.mjs#<anonymous>: a single dispatch"].join("\n");
  const warnings = await lengthWarnings(root, { changed: [], base: () => undefined, exceptions: async () => ({ entries: parseExceptions(rule) }) });

  assert.deepEqual(warnings, [`exceptions list entry packages/x/src/a.test.mjs#<callback of test> is stale (80 lines, at or under 80): drop it from ${EXCEPTIONS_RECORD}`]);
});

test("14.18 · the length rule warns on a long file and function under factory/plugins/ as it does under packages/", async (t) => {
  const long = text(fn("big", 81), consts(520));
  const changed = ["factory/plugins/voice/src/long.mjs", "docs/factory/plugins/voice/src/long.mjs", "packages/p/src/long.mjs"];
  const root = tree(t, Object.fromEntries(changed.map((file) => [file, long])));
  const warnings = await lengthWarnings(root, { changed, base: () => undefined, exceptions: none });

  assert.deepEqual(
    warnings.map((warning) => warning.split(": decompose")[0]),
    [
      "factory/plugins/voice/src/long.mjs is 601 lines, past the 600-line limit for a file",
      "factory/plugins/voice/src/long.mjs:1 big is 81 lines, past the 80-line limit for a function",
      "packages/p/src/long.mjs is 601 lines, past the 600-line limit for a file",
      "packages/p/src/long.mjs:1 big is 81 lines, past the 80-line limit for a function",
    ],
    warnings.join("\n"),
  );
});

const block = (open, length) => [open, ...steps(length - 2, "  "), "});"];
const holding = (open, ...inner) => [open, ...inner.flat(), "});"];
const plain = (name, length) => [`function ${name}() {`, ...steps(length - 2, "  "), "}"];
const pastFunction = (file, source, open, name, length) => `${file}:${lineOf(source, open)} ${name} is ${length} lines, past the 80-line limit for a function`;
const headsOf = (warnings) => warnings.map((warning) => warning.split(": decompose")[0]);

test("14.9 · the callback handed to describe(), describe.skip() or describe.only() is not warned on whatever its length, while a test's, test.skip()'s and test.only()'s callback inside it, any other function there, and a near-miss callee still are", async (t) => {
  const inside = text(
    holding(
      "describe(backend.label, () => {",
      block('test("one", () => {', 81),
      block('test.skip("two", () => {', 82),
      block('test.only("three", () => {', 83),
      block('test("at the limit", () => {', 80),
      block("before(() => {", 84),
      plain("helper", 85),
    ),
  );
  const beside = text(
    block('describe.skip("skipped", () => {', 90),
    block('describe.only("focused", () => {', 91),
    block('describe("named", function suite() {', 92),
    block('describeBackend("near miss", () => {', 86),
    block('fake.describe("another object", () => {', 87),
  );
  const [a, b] = ["packages/x/src/inside.test.mjs", "packages/x/src/beside.test.mjs"];
  const root = tree(t, { [a]: inside, [b]: beside });
  const warnings = await lengthWarnings(root, { changed: [a, b], base: () => undefined, exceptions: none });

  assert.deepEqual(
    headsOf(warnings),
    [
      pastFunction(a, inside, 'test("one", () => {', "<callback of test>", 81),
      pastFunction(a, inside, 'test.skip("two", () => {', "<callback of skip>", 82),
      pastFunction(a, inside, 'test.only("three", () => {', "<callback of only>", 83),
      pastFunction(a, inside, "before(() => {", "<callback of before>", 84),
      pastFunction(a, inside, "function helper() {", "helper", 85),
      pastFunction(b, beside, 'describeBackend("near miss", () => {', "<callback of describeBackend>", 86),
      pastFunction(b, beside, 'fake.describe("another object", () => {', "<callback of describe>", 87),
    ],
    warnings.join("\n"),
  );
});

test("14.9 · a describe() callback's lines still count to its file's 600: a test file of one describe() around tests each under 80 lines, 610 lines in all, gets the file's warning alone", async (t) => {
  const tests = Array.from({ length: 8 }, (_, i) => block(`test("case ${i}", () => {`, 76));
  const file = "packages/x/src/long.test.mjs";
  const root = tree(t, { [file]: text(holding('describe("store", () => {', ...tests)) });
  const warnings = await lengthWarnings(root, { changed: [file], base: () => undefined, exceptions: none });

  assert.deepEqual(headsOf(warnings), [`${file} is 610 lines, past the 600-line limit for a file`], warnings.join("\n"));
});

test("14.9 · a test.skip() callback past 80 is paired with its own base beside a describe.skip() callback of the same name: the one the change grows is warned on, the one it leaves is not", async (t) => {
  const version = (suite, grows) => text(block('describe.skip("suite", () => {', suite), block('test.skip("grows", () => {', grows), block('test.skip("steady", () => {', 88));
  const before = version(200, 85);
  const after = version(201, 90);
  const file = "packages/x/src/skips.test.mjs";
  const root = tree(t, { [file]: after });
  const warnings = await lengthWarnings(root, { changed: [file], base: () => before, exceptions: none });

  assert.deepEqual(headsOf(warnings), [pastFunction(file, after, 'test.skip("grows", () => {', "<callback of skip>", 90)], warnings.join("\n"));
});

test("14.11 · an exceptions-list entry naming a describe(), describe.skip() or describe.only() callback silences nothing, so it is reported stale as one whose function is gone, unless a measured function of that name is past 80", async (t) => {
  const root = tree(t, {
    "packages/x/src/plain.test.mjs": text(block('describe("case", () => {', 90), block('describe("named", function suite() {', 90)),
    "packages/x/src/skip.test.mjs": text(block('describe.skip("case", () => {', 90)),
    "packages/x/src/only.test.mjs": text(block('describe.only("case", () => {', 90), block('test.only("case", () => {', 80)),
    "packages/x/src/mixed.test.mjs": text(block('describe.skip("case", () => {', 90), block('test.skip("case", () => {', 81)),
  });
  const rule = [
    "- packages/x/src/plain.test.mjs#<callback of describe>: kept whole",
    "- packages/x/src/plain.test.mjs#suite: kept whole",
    "- packages/x/src/skip.test.mjs#<callback of skip>: kept whole",
    "- packages/x/src/only.test.mjs#<callback of only>: kept whole",
    "- packages/x/src/mixed.test.mjs#<callback of skip>: one scenario per step",
  ].join("\n");
  const warnings = await lengthWarnings(root, { changed: [], base: () => undefined, exceptions: async () => ({ entries: parseExceptions(rule) }) });

  const stale = (named, why) => `exceptions list entry packages/x/src/${named} is stale (${why}): drop it from ${EXCEPTIONS_RECORD}`;
  assert.deepEqual(warnings, [
    stale("plain.test.mjs#<callback of describe>", "its function is gone"),
    stale("plain.test.mjs#suite", "its function is gone"),
    stale("skip.test.mjs#<callback of skip>", "its function is gone"),
    stale("only.test.mjs#<callback of only>", "80 lines, at or under 80"),
  ]);
});
