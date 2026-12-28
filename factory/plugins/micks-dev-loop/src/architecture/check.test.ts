import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { check, checkoutOf } from "./check.js";



function plant(t: TestContext, files: Record<string, string>): string {
  const at = mkdtempSync(path.join(tmpdir(), "check-"));
  t.after(() => removeTemp(at));
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(at, file)), { recursive: true });
    writeFileSync(path.join(at, file), text);
  }
  return at;
}

const KEPT = {
  "package.json": JSON.stringify({ name: "shop", workspaces: ["packages/cart", "packages/checkout"] }),
  "packages/cart/package.json": JSON.stringify({ name: "cart" }),
  "packages/cart/src/cart.js": "export const add = (a, b) => a + b;\n",
  "packages/cart/test/cart.test.js": 'import { test } from "node:test";\nimport { add } from "../src/cart.js";\ntest("1.1 adds", () => add(1, 2));\n',
  "packages/checkout/package.json": JSON.stringify({ name: "checkout", dependencies: { cart: "*" } }),
  "packages/checkout/src/pay.js": "export const pay = () => 0;\n",
  "packages/checkout/test/pay.test.js": 'import { test } from "node:test";\nimport { pay } from "../src/pay.js";\ntest("1.1 pays", () => pay());\n',
};

test("23.1 · a checkout that keeps both rules passes, saying so", async (t: TestContext) => {
  const report = await check(plant(t, KEPT));
  assert.equal(report.passed, true, report.text);
  assert.match(report.text, /package rule: kept/);
  assert.match(report.text, /allocation rule: kept/);
  assert.match(report.text, /passed/);
});

test("23.1 · a checkout that breaks either rule fails, naming every problem", async (t: TestContext) => {
  const report = await check(plant(t, {
    ...KEPT,
    "packages/cart/package.json": JSON.stringify({ name: "cart", devDependencies: { checkout: "*" } }),
    "packages/checkout/src/refund.js": "export const refund = () => 0;\n",
  }));
  assert.equal(report.passed, false);
  assert.equal(report.packageRule.length, 1, report.text);
  assert.match(report.text, /cart → checkout → cart/);
  assert.deepEqual(report.allocationRule.length, 1, report.text);
  assert.match(report.text, /packages\/checkout\/src\/refund\.js \(1 lines\)/);
  assert.match(report.text, /failed/);
});

test("23.2 · it reads the checkout a folder is in, and a folder outside any repository as itself", (t: TestContext) => {
  const loose = plant(t, KEPT);
  assert.equal(checkoutOf(loose), loose);
  execFileSync("git", ["init", "-q"], { cwd: loose });
  assert.equal(realpathSync.native(checkoutOf(path.join(loose, "packages", "cart"))), realpathSync.native(loose));
});

test("23.4 · a project whose package imports an existing app from outside it, by link: and deep paths, passes; a rule broken inside it still fails", async (t: TestContext) => {
  const at = plant(t, {
    "app/package.json": JSON.stringify({ name: "shop-app", dependencies: { "shop-app-lib": "link:./lib" } }),
    "app/lib/package.json": JSON.stringify({ name: "shop-app-lib", dependencies: { "shop-app": "link:.." } }),
    "app/src/prices.js": "export const price = () => 1;\n",
    ...Object.fromEntries(Object.entries(KEPT).map(([file, text]) => [`project/${file}`, text])),
    "project/packages/checkout/package.json": JSON.stringify({ name: "checkout", dependencies: { cart: "*", "shop-app": "link:../../../app" } }),
    "project/packages/checkout/src/pay.js": 'import { price } from "shop-app/src/prices.js";\nexport const pay = () => price();\n',
  });
  const project = path.join(at, "project");
  const report = await check(project);
  assert.equal(report.passed, true, report.text);

  writeFileSync(path.join(project, "packages/checkout/src/refund.js"), "export const refund = () => 0;\n");
  const broken = await check(project);
  assert.equal(broken.passed, false);
  assert.deepEqual(broken.allocationRule.length, 1, broken.text);
});

test("23.5 · a checkout's frames, declared in its storytree.check.json, are read: a declared frame passes, an undeclared one fails", async (t: TestContext) => {
  const shell = {
    ...KEPT,
    "package.json": JSON.stringify({ name: "shop", workspaces: ["packages/cart", "packages/checkout", "apps/shell"] }),
    "apps/shell/package.json": JSON.stringify({ name: "shell", dependencies: { cart: "*" } }),
    "apps/shell/src/main.js": "export const start = () => 0;\n",
    "apps/shell/test/main.test.js": 'import { test } from "node:test";\nimport { start } from "../src/main.js";\ntest("1.2 starts", () => start());\n',
  };
  const undeclared = await check(plant(t, shell));
  assert.equal(undeclared.passed, false);
  assert.match(undeclared.text, /apps\/shell is neither a story's package nor the frame/);

  const declared = await check(plant(t, { ...shell, "storytree.check.json": JSON.stringify({ frames: [{ story: "cart", dirs: ["apps/shell"] }] }) }));
  assert.equal(declared.passed, true, declared.text);
});

test("23.6 · a checkout's sanctioned edges, declared in its storytree.check.json, are read: a sanctioned story-to-front-door edge passes, an unsanctioned one fails", async (t: TestContext) => {
  const frames = [{ story: "checkout", dirs: ["packages/checkout"], frontDoor: true }];
  const leaning = { ...KEPT, "packages/cart/package.json": JSON.stringify({ name: "cart", dependencies: { checkout: "*" } }), "packages/checkout/package.json": JSON.stringify({ name: "checkout" }) };
  const unsanctioned = await check(plant(t, { ...leaning, "storytree.check.json": JSON.stringify({ frames }) }));
  assert.equal(unsanctioned.passed, false);
  assert.match(unsanctioned.text, /cart → checkout is a story depending on [^,\n]*front door/);

  const edges = [{ from: "cart", to: "checkout", said: "cart may lean on checkout", on: "2026-10-14" }];
  const sanctioned = await check(plant(t, { ...leaning, "storytree.check.json": JSON.stringify({ frames, edges }) }));
  assert.equal(sanctioned.passed, true, sanctioned.text);
});

test("23.8 · a change whose test asserts an expression equal to itself fails the check, by file and line; without origin/main the check says it did not run", async (t: TestContext) => {
  const at = plant(t, KEPT);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: at, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  const loose = await check(at);
  assert.equal(loose.passed, true, loose.text);
  assert.match(loose.text, /self-equal assertion check: not run \(origin\/main is not in this checkout/);

  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const kept = await check(at);
  assert.equal(kept.passed, true, kept.text);
  assert.match(kept.text, /self-equal assertion check: kept/);

  writeFileSync(path.join(at, "packages/cart/test/cart.test.js"), 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { add } from "../src/cart.js";\nconst SUM = add(1, 2);\ntest("1.1 adds", () => assert.equal(SUM, SUM));\n');
  const tripped = await check(at);
  assert.equal(tripped.passed, false, tripped.text);
  assert.match(tripped.text, /self-equal assertion check: 1 problem\.\n {2}- packages\/cart\/test\/cart\.test\.js:5 /);
  assert.match(tripped.text, /storytree check failed/);
});

test("23.12 · a change whose test skips with no reason led by its kind fails the check, named by file, line and test; a kinded skip keeps it", async (t: TestContext) => {
  const at = plant(t, KEPT);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: at, stdio: "ignore" });
  git("init", "-q");
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const file = path.join(at, "packages/cart/test/cart.test.js");
  const skipped = (reason: string) => `import { test } from "node:test";\nimport { add } from "../src/cart.js";\ntest("1.1 adds", { skip: ${JSON.stringify(reason)} }, () => add(1, 2));\n`;

  writeFileSync(file, skipped("needs a key"));
  const tripped = await check(at);
  assert.equal(tripped.passed, false, tripped.text);
  assert.match(tripped.text, /unkinded skip check: 1 problem\.\n {2}- packages\/cart\/test\/cart\.test\.js:3 skips "1\.1 adds" /);

  writeFileSync(file, skipped("owner: needs a key"));
  const kept = await check(at);
  assert.equal(kept.passed, true, kept.text);
  assert.match(kept.text, /unkinded skip check: kept/);
});
