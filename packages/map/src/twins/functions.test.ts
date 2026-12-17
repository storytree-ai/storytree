import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { codeHash, readNodeFunctions } from "./functions.js";

const TOTAL_PRICE = [
  "export function totalPrice(items, taxRate) {",
  "  let total = 0;",
  "  for (const item of items) {",
  "    total += item.price * item.quantity;",
  "  }",
  "  const tax = total * taxRate;",
  "  const shipped = helper(items.length, tax);",
  "  return Math.max(total + tax + shipped, 0);",
  "}",
  "",
  "export function tiny(a) { return a + 1; }",
  "",
  "export function outer(rows) {",
  "  const inner = (row) => {",
  "    const keys = Object.keys(row);",
  "    const values = keys.map((key) => row[key]);",
  "    const joined = values.join(\",\") + \"|\" + keys.length;",
  "    return joined.toUpperCase() + String(values.length);",
  "  };",
  "  return rows.map(inner).join(\"\\n\") + rows.length + \"end\" + \"!\";",
  "}",
  "",
  "export const scaleAll = (values, factor) => {",
  "  const scaled = [];",
  "  for (let index = 0; index < values.length; index++) {",
  "    scaled.push(values[index] * factor + index - values.length);",
  "  }",
  "  return scaled;",
  "};",
  "",
  "export class Cart {",
  "  total(items) {",
  "    let sum = 0;",
  "    for (const item of items) {",
  "      sum += item.price * item.quantity - item.discount + item.fee;",
  "      sum += item.tax * item.rate;",
  "    }",
  "    return sum > 0 ? sum : 0;",
  "  }",
  "}",
  "",
].join("\n");

const SAME_SHAPE = [
  "export function sumAll(entries, rate) {",
  "  let acc = 5;",
  "  for (const entry of entries) {",
  "    acc += entry.cost * entry.count;",
  "  }",
  "  const levy = acc * rate;",
  "  const sent = assist(entries.length, levy);",
  "  return Math.min(acc + levy + sent, 9);",
  "}",
  "",
].join("\n");

const ANONYMOUS = [
  "export default function (items) {",
  "  let sum = 0;",
  "  for (const item of items) {",
  "    sum += item.price * item.quantity - item.discount + item.fee;",
  "    sum += item.tax * item.rate + item.shipping - item.refund;",
  "  }",
  "  return sum > 0 ? sum : 0;",
  "}",
  "",
].join("\n");

async function fixture(files: Readonly<Record<string, string>>): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), "twins-functions-"));
  for (const [name, text] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), text);
  }
  return folder;
}

test("11.1 · a node's functions are those of 40 tokens or more, nested ones as their own entries, each with its file, lines, name, node, code and hash", async () => {
  const folder = await fixture({ "src/prices.ts": TOTAL_PRICE, "src/sub/anon.mjs": ANONYMOUS });
  try {
    const found = await readNodeFunctions(folder, "shop");
    const sorted = [...found].sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
    assert.deepEqual(
      sorted.map(({ node, file, line, endLine, name }) => ({ node, file, line, endLine, name })),
      [
        { node: "shop", file: "src/prices.ts", line: 1, endLine: 9, name: "totalPrice" },
        { node: "shop", file: "src/prices.ts", line: 13, endLine: 21, name: "outer" },
        { node: "shop", file: "src/prices.ts", line: 14, endLine: 19, name: "inner" },
        { node: "shop", file: "src/prices.ts", line: 23, endLine: 29, name: "scaleAll" },
        { node: "shop", file: "src/prices.ts", line: 32, endLine: 39, name: "total" },
        { node: "shop", file: "src/sub/anon.mjs", line: 1, endLine: 8, name: "<anon>" },
      ],
    );
    for (const entry of found) {
      assert.ok(entry.tokens >= 40, `${entry.name} has ${entry.tokens} tokens`);
      assert.equal(entry.hash, codeHash(entry.code));
    }
    const [total, outer, inner] = sorted;
    assert.ok(total!.code.startsWith("function totalPrice(items, taxRate) {") && total!.code.endsWith("}"), total!.code);
    assert.ok(outer!.code.includes(inner!.code), "the nested function's code is inside its container's");
  } finally {
    await removeTemp(folder);
  }
});

test("11.1 · functions under the token floor are left out, and the floor is the caller's to lower", async () => {
  const folder = await fixture({ "src/prices.ts": TOTAL_PRICE });
  try {
    const all = await readNodeFunctions(folder, "shop", 1);
    const tiny = all.find(({ name }) => name === "tiny");
    assert.ok(tiny !== undefined && tiny.tokens < 40, "the short function is read once the floor is lowered");
    assert.deepEqual((await readNodeFunctions(folder, "shop")).map(({ name }) => name).includes("tiny"), false);
    assert.equal((await readNodeFunctions(folder, "shop", tiny!.tokens)).some(({ name }) => name === "tiny"), true, "a floor equal to its tokens keeps it");
    assert.equal((await readNodeFunctions(folder, "shop", tiny!.tokens + 1)).some(({ name }) => name === "tiny"), false, "a floor above its tokens drops it");
  } finally {
    await removeTemp(folder);
  }
});

test("11.1 · tests, specs, config and declaration files and the node_modules, dist, testing, test, tests, __fixtures__ and fixtures folders are left out; .ts .tsx .mts .mjs .js and .cjs files are read", async () => {
  const kept = {
    "src/a.ts": TOTAL_PRICE,
    "src/b.tsx": ANONYMOUS,
    "src/c.mts": SAME_SHAPE,
    "src/d.mjs": SAME_SHAPE.replace("sumAll", "sumD"),
    "src/e.js": SAME_SHAPE.replace("sumAll", "sumE"),
    "src/f.cjs": SAME_SHAPE.replace("sumAll", "sumF"),
  };
  const left = Object.fromEntries([
    "src/a.test.ts", "src/a.spec.ts", "src/a.d.ts", "src/a.config.ts",
    "node_modules/x/y.js", "dist/x.js", "src/testing/x.ts", "src/test/x.ts", "src/tests/x.ts", "src/__fixtures__/x.ts", "src/fixtures/x.ts",
  ].map((name) => [name, SAME_SHAPE.replace("sumAll", `left${name.replace(/\W/g, "")}`)]));
  const folder = await fixture({ ...kept, ...left });
  try {
    const files = new Set((await readNodeFunctions(folder, "shop")).map(({ file }) => file));
    assert.deepEqual([...files].sort(), Object.keys(kept).sort());
  } finally {
    await removeTemp(folder);
  }
});

test("11.1 · a function's hash ignores comments and whitespace and changes with any other character, its shape ignores names and literals, and its calls are the callee and member names it calls", async () => {
  assert.equal(codeHash("a /* c */ b // d\n  c"), createHash("sha256").update("a b c").digest("hex"));
  assert.equal(codeHash("  a\n\n\tb  "), codeHash("a b"));
  assert.notEqual(codeHash("a b"), codeHash("a c"));

  const folder = await fixture({ "src/prices.ts": TOTAL_PRICE, "src/same.ts": SAME_SHAPE });
  try {
    const found = await readNodeFunctions(folder, "shop");
    const total = found.find(({ name }) => name === "totalPrice")!;
    const same = found.find(({ name }) => name === "sumAll")!;
    assert.deepEqual(same.shape, total.shape, "two bodies differing only in names and literals have the same shape");
    assert.equal(total.tokens, total.shape.length);
    assert.ok(total.shape.includes("I") && total.shape.includes("L") && total.shape.includes("return") && total.shape.includes("const"), total.shape.join(" "));
    assert.ok(!total.shape.includes("items") && !total.shape.includes("total") && !total.shape.includes("0"), "no name or literal survives");
    assert.deepEqual([...new Set(total.calls)].sort(), ["helper", "max"]);
    assert.deepEqual([...new Set(same.calls)].sort(), ["assist", "min"]);
    assert.notEqual(same.hash, total.hash);
  } finally {
    await removeTemp(folder);
  }
});
