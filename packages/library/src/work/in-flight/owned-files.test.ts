import assert from "node:assert/strict";
import { test } from "node:test";

const CART = "capability_4b1c0a9d2e31";
const TILL = "capability_8f27d5b06a14";
const ADDRESS = "capability_19ce7a3f5b82";
const SPEECH = "capability_d3a0c64e9f57";
const SHOP = { id: "story_6a2f9c1e0b47", title: "Shop" };
const VOICE = { id: "story_c58d3e7a1f09", title: "Voice" };
const RADIO = { id: "story_e1b47c2d9a63", title: "Radio" };
const PLAN = {
  stories: [
    { ...SHOP, capabilities: [{ id: CART, title: "1 · Cart" }, { id: TILL, title: "2 · Till" }] },
    { ...VOICE, plugin: "voice", capabilities: [{ id: ADDRESS, title: "1 · The address" }, { id: SPEECH, title: "2 · Speech" }] },
    { ...RADIO, plugin: "radio", capabilities: [] },
  ],
};

const CART_FILE = "packages/shop/src/cart.ts";
const TILL_FILE = "packages/shop/src/till/total.ts";
const UNOWNED = ["packages/shop/package.json", "packages/shop/src/index.ts"];
const VOICE_FILES = ["plugins/voice/src/listen.ts", "plugins/voice/box/trunks-grants.sql", "plugins/voice/src/role.test.ts"];
const RADIO_FILE = "plugins/radio/src/tune.ts";
const PLACES: Readonly<Record<string, { story: typeof SHOP; capability?: string }>> = Object.fromEntries([
  [CART_FILE, { story: SHOP, capability: CART }],
  [TILL_FILE, { story: SHOP, capability: TILL }],
  ...UNOWNED.map((file) => [file, { story: SHOP }]),
  ...VOICE_FILES.map((file) => [file, { story: VOICE }]),
  [RADIO_FILE, { story: RADIO }],
]);

interface Increment {
  title?: string;
  objective?: string;
  body?: string;
  capabilities?: readonly string[];
}

async function refusal(increment: Increment, project = "storytree"): Promise<string | undefined> {
  const { refuseOwnedFiles } = await import("./owned-files.js");
  return refuseOwnedFiles(project, increment, async (paths) => paths.map((file) => ({ file, ...PLACES[file] })), async () => PLAN);
}

function assertNames(said: string | undefined, named: readonly string[], unnamed: readonly string[] = []): void {
  assert.ok(said !== undefined, `refused, naming ${named.join(", ")}`);
  for (const one of named) assert.ok(said.includes(one), `names ${one}: ${said}`);
  for (const one of unnamed) assert.ok(!said.includes(one), `does not name ${one}: ${said}`);
}

test("10.109 · an empty or omitted capabilities list with an owned file named in the title, objective or body is refused, naming the file and the capability that owns it", async () => {
  for (const field of ["title", "objective", "body"] as const) {
    for (const capabilities of [undefined, []]) {
      const increment = { title: "Round prices", objective: "Round them", body: "Read the records", [field]: `Change ${CART_FILE} so it rounds`, ...(capabilities === undefined ? {} : { capabilities }) };
      assertNames(await refusal(increment), [CART_FILE, CART], [TILL, ADDRESS]);
    }
  }
});

test("10.109 · each owned file named is in the refusal with its own capability's id", async () => {
  assertNames(await refusal({ title: "Round prices", body: `Change ${CART_FILE} and ${TILL_FILE}`, capabilities: [] }), [CART_FILE, CART, TILL_FILE, TILL]);
});

test("10.109 · an owned file is found with a line ending, in backticks or parentheses, and ending a sentence", async () => {
  for (const body of [`See ${CART_FILE}:66 for the check`, `Change \`${CART_FILE}\` only`, `The check (${CART_FILE}) is wrong`, `The fault is in ${CART_FILE}.`, `The check is at ${CART_FILE}:66.`]) {
    assertNames(await refusal({ title: "Round prices", body, capabilities: [] }), [CART_FILE, CART]);
  }
});

test("10.109 · a file in a plugin's story with no capability resolved is refused, naming the file and every capability id of that story", async () => {
  for (const file of VOICE_FILES) {
    assertNames(await refusal({ title: "Hear better", body: `Change ${file}`, capabilities: [] }), [file, ADDRESS, SPEECH], [CART, TILL]);
  }
});

test("10.109 · a file in a plugin's story that holds no capability is not refused, nor named beside a file that is", async () => {
  assert.equal(await refusal({ title: "Tune in", body: `Change ${RADIO_FILE}`, capabilities: [] }), undefined);
  assertNames(await refusal({ title: "Tune in", body: `Change ${RADIO_FILE} and ${CART_FILE}`, capabilities: [] }), [CART_FILE, CART], [RADIO_FILE]);
});

test("10.109 · a package story's file that no capability owns is not refused", async () => {
  assertNames(await refusal({ title: "Round prices", body: `Change ${CART_FILE}`, capabilities: [] }), [CART]);
  assert.equal(await refusal({ title: "Export it", body: `Change ${UNOWNED.join(" and ")}`, capabilities: [] }), undefined);
});

test("10.109 · nothing is returned when the list names a capability, the project is another, or the text names no such file", async () => {
  const naming = { title: "Round prices", body: `Change ${CART_FILE}` };
  assertNames(await refusal({ ...naming, capabilities: [] }), [CART]);
  assert.equal(await refusal({ ...naming, capabilities: [TILL] }), undefined, "a listed capability");
  assert.equal(await refusal({ ...naming, capabilities: [] }, "another-project"), undefined, "another project");
  assert.equal(await refusal({ title: "Study", objective: "Read and/or note it", body: "Read README.md and docs/notes/pricing.md, then src/elsewhere.ts:4", capabilities: [] }), undefined, "no file a story holds");
});
