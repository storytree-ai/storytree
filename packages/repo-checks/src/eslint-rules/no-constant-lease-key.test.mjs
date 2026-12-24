import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../lint/oxlint.mjs";

const RULE = "storytree/no-constant-lease-key";
const DIAGNOSTIC = "takes a lease on the shared lease database under a constant key and nothing releases it when the test fails, so one failed run leaves the key held and every later run on the same Postgres waits for it (escape_01ff787a356f): give the lease a per-run key (randomBytes or uniqueProjectName), or release it in a finally or t.after";
const TAKES = /(?:takeLease|holdLease)\(\{/;
const lineOf = (code) => code.split("\n").findIndex((text) => TAKES.test(text)) + 1;
const lint = ({ valid, invalid }) => {
  const cases = [...valid.map((entry) => ({ ...entry, refused: false })), ...invalid.map((entry) => ({ ...entry, refused: true }))];
  const results = oxlint.ruleHits(cases.map(({ code, file }) => ({ file, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, refused } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), refused ? [lineOf(code)] : [], `case ${index}: ${code}`);
    hits.forEach((hit) => assert.equal(hit.message, DIAGNOSTIC, `case ${index}: ${code}`));
  });
};

const inFile = (code, file = "packages/x/src/case.test.ts") => ({ code: `import { after, afterEach, beforeEach, describe, test } from "node:test";\n${code}\n`, file });
const inTest = (...body) => `test("takes", async (t) => {\n  ${body.join("\n  ")}\n});`;
const inSuite = (name, ...body) => `describe("${name}", () => {\n  ${body.join("\n  ")}\n});`;
const cleaned = (body, ...cleanup) => `try {\n    ${body}\n  } finally {\n    ${cleanup.join("\n    ")}\n  }`;
const taking = (key, call = "takeLease") => `${call}({ db, ${key}, capacity: 1, holder, alive: () => true })`;
const holding = (key, call = "holdLease") => `${call}({ db, ${key}, holder, live: () => true })`;
const leased = (key) => `const lease = await ${taking(key)};`;

const LITERAL = `key: "another-key"`;
const CONSTANT = `const KEY = "another-key";`;
const DELETE_KEY = (key) => `db.query("DELETE FROM lease_tickets WHERE key = $1", [${key}])`;
const DELETE_QUOTED = `db.query("DELETE FROM lease_tickets WHERE key = 'another-key'")`;
const RELEASE_KEY = `releaseLease({ db, key: "another-key", session })`;

const PLANT = `const shared = leases as unknown as { takeLease: (options: object) => Promise<{ release: () => Promise<void> }> };
test("reaps only its own", async () => {
  const bystander = await shared.takeLease({
    db,
    key: "another-key",
    capacity: 1,
    holder: holderOf(1),
    alive: () => true,
  });
  assert.equal(bystander.ticket, "1");
  await bystander.release();
});`;

const VALID = [
  inFile(inTest(leased("key: newKey()"))),
  inFile(inTest(leased(`key: uniqueProjectName("lane")`))),
  inFile(inTest("const key = newKey();", leased("key"))),
  inFile(inTest(leased("key: `lane-${randomBytes(4).toString(\"hex\")}`"))),
  inFile(inTest("const id = randomUUID();", "const key = `lane-${id}`;", leased("key"))),
  inFile(`const guard = (run) => ${taking("key: `question-prep:${run.questions[0]}`")};`),
  inFile(`const take = (key) => ${taking("key")};`),
  inFile(`const key = "another-key";\nconst take = (key) => ${taking("key")};`),
  inFile(`${inTest(`const key = "another-key";`, "assert.ok(key);")}\n${inTest("const key = newKey();", leased("key"))}`),
  inFile(inTest(`let key = "lane";`, "key = `${key}-${process.pid}`;", leased("key"))),
  inFile(inTest("let lease;", cleaned(`lease = await ${taking(LITERAL)};`, "await lease?.release();"))),
  inFile(inTest(leased(LITERAL), cleaned("assert.ok(lease);", "await lease.release();"))),
  inFile(inTest(leased(LITERAL), "t.after(() => lease.release());", "assert.ok(lease);")),
  inFile(inTest(leased(LITERAL), "t.after(async () => { await releaseLease(db, lease.ticket); });", "assert.ok(lease);")),
  inFile(`let lease;\nafterEach(() => lease?.release());\n${inTest(`lease = await ${taking(LITERAL)};`)}`),
  inFile(`after(() => ${DELETE_KEY(`"another-key"`)});\n${inTest(`await ${taking(LITERAL)};`)}`),
  inFile(`${CONSTANT}\nafterEach(async () => { await ${DELETE_KEY("KEY")}; });\n${inTest(`await ${taking("key: KEY")};`)}`),
  inFile(inTest(cleaned(`await ${taking(LITERAL)};`, `await ${DELETE_KEY(`"another-key"`)};`))),
  inFile(inTest(`const held = await ${taking(LITERAL)};`, cleaned("assert.ok(held);", "await releaseLease(db, held.ticket);"))),
  inFile(inTest(`const held = await ${taking(LITERAL, "leases.takeLease")};`, cleaned("assert.ok(held);", "await leases.releaseLease(db, held.ticket);"))),
  inFile(inTest(`const key = "another-key";`, cleaned(`await ${holding("key")};`, "await releaseLease({ db, key, session });"))),
  inFile(inTest(cleaned(`await ${holding(LITERAL)};`, `await releaseLease({ db, key: "another-key", session });`))),
  inFile(`${CONSTANT}\n${inTest(cleaned(`await ${holding("key: KEY")};`, `await expireLease({ db, key: KEY, session, ending: "released" });`))}`),
  inFile(inTest(cleaned(`await ${taking(LITERAL)};`, `await ${DELETE_QUOTED};`))),
  inFile(`afterEach(() => ${DELETE_QUOTED});\n${inTest(`await ${taking(LITERAL)};`)}`),
  inFile(inSuite("guarded", `after(() => ${RELEASE_KEY});`, inTest(`await ${taking(LITERAL)};`))),
  inFile(inSuite("outer", `afterEach(() => ${RELEASE_KEY});`, inSuite("inner", inTest(`await ${taking(LITERAL)};`)))),
  inFile(inTest(`await queue.take({ db, ${LITERAL} });`)),
  inFile(inTest(leased(LITERAL)), "packages/x/src/case.ts"),
  inFile(`export const guard = () => ${taking(LITERAL)};`, "packages/x/src/testing/wake-door.ts"),
];

const INVALID = [
  inFile(PLANT),
  inFile(inTest(`await ${taking(LITERAL)};`)),
  inFile(inTest(`await ${holding(LITERAL)};`)),
  inFile(inTest(`await ${holding(LITERAL, "leases.holdLease")};`, "await releaseLease({ db, key: \"another-key\", session });")),
  inFile(inTest(leased(LITERAL), "assert.ok(lease);"), "packages/x/src/case.test.mjs"),
  inFile(inTest(leased("key: `another-key`"), "await lease.release();")),
  inFile(inTest(leased("key: `question-prep:${\"q1\"}`"), "await lease.release();")),
  inFile(`const ID = "q1";\n${inTest(leased("key: `question-prep:${ID}`"), "await lease.release();")}`),
  inFile(`${CONSTANT}\n${inTest(leased("key: KEY"), "await lease.release();")}`),
  inFile(inTest(`const key = "another-key";`, leased("key"), "await lease.release();")),
  inFile(inTest("const key = `another-key`;", leased("key"), "await lease.release();")),
  inFile(inTest(`const bystander = await ${taking(LITERAL)};`, `const held = await ${taking(`key: "held-key"`)};`, cleaned("assert.ok(bystander);", "await held.release();"))),
  inFile(inTest(cleaned(`await ${holding(LITERAL)};`, `await releaseLease({ db, key: "other-key", session });`))),
  inFile(inTest(cleaned(`await ${taking(LITERAL)};`, `await ${DELETE_KEY(`"other-key"`)};`))),
  inFile(inTest(cleaned(`await ${taking(LITERAL)};`, `await db.query("SELECT ticket FROM lease_tickets WHERE key = $1", ["another-key"]);`))),
  inFile(inTest(leased(LITERAL), cleaned("assert.ok(lease);", "t.diagnostic(lease.ticket);"))),
  inFile(`let lease;\n${inTest(`lease = await ${taking(LITERAL)};`)}\n${inTest(cleaned("assert.ok(lease);", "await lease.release();"))}`),
  inFile(`let lease;\n${inTest(`lease = await ${taking(LITERAL)};`)}\n${inTest("t.after(() => lease.release());")}`),
  inFile(inSuite("across tests", "let lease;", inTest(`lease = await ${taking(LITERAL)};`), inTest(cleaned("assert.ok(lease);", "await lease.release();")))),
  inFile(inSuite("across tests", "let lease;", inTest(`lease = await ${taking(LITERAL)};`), inTest("t.after(() => lease.release());"))),
  inFile(`${inSuite("cleans", `after(() => ${RELEASE_KEY});`)}\n${inSuite("takes", inTest(`await ${taking(LITERAL)};`))}`),
  inFile(inSuite("outer", inSuite("cleans", `afterEach(() => ${RELEASE_KEY});`), inSuite("takes", inTest(`await ${taking(LITERAL)};`)))),
  inFile(`beforeEach(() => ${DELETE_KEY(`"another-key"`)});\n${inTest(`await ${taking(LITERAL)};`)}`),
  inFile(`afterEach(() => ${DELETE_KEY(`"other-key"`)});\n${inTest(`await ${taking(LITERAL)};`)}`),
];

test("8.65 · storytree/no-constant-lease-key refuses, in a test file, a call of takeLease or holdLease (by name, or as a method of any object) whose options object's key is a constant string (a string literal, a template whose every part is constant, or a same-file const holding either, shorthand key included), at the call's line, its message naming escape_01ff787a356f and the fix (a per-run key from randomBytes or uniqueProjectName, or a release in a finally or t.after), unless a finally block of the same test, or an after or afterEach callback in it, in a describe enclosing it or at file level, releases that lease: a release, releaseLease or expireLease call, or a query deleting from lease_tickets, naming the lease's variable or its key; a key built from anything else, and the same code outside a test file, pass", () => {
  lint({ valid: VALID, invalid: INVALID });
});
