import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { readClaims } from "@storytree/session-management";
import { claudeCode, idOf, withAgent } from "../testing/agent.js";
import { withTempDir } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout } from "@storytree/project-and-caller/testing/pg";
import { CONTRACT_DEFINITION } from "../instructions/habits.js";
import { checksPlugin } from "../testing/checks-plugin.js";
import { FOUNDED, planned, withProject } from "../testing/tool-world.js";

test("11.1 it claims the capability, sees who is on what, reports the contract red then green (reported moves from failing to passing, verified stays not checked), and reports it landed, which ends the claim", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Email form", ...FOUNDED }));
      const contract = idOf(await agent.call("plan_contract", { capability, title: "Rejects a bad email" }));

      const claimed = await agent.call("claim", { capability, reason: "building the email form" });
      assert.equal(claimed.isError, false, claimed.text);
      const arc = idOf(await agent.call("plan_arc", { title: "Launch", intent: "Ship signup", end_state: "Visitors join" }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Signup release", objective: "Ship the form", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the signup release" })).isError, false);
      const plan = await agent.call("show_plan");
      assert.deepEqual(
        (plan.data.claims as { capability?: string; increment?: string; session: string; label: string; reason: string }[]).map(({ capability, increment, session, label, reason }) => ({
          held: capability ?? increment,
          session,
          label,
          reason,
        })),
        [
          { held: capability, session: "claude-1", label: "Claude Code", reason: "building the email form" },
          { held: increment, session: "claude-1", label: "Claude Code", reason: "driving the signup release" },
        ],
      );
      assert.ok(plan.text.split("\n").some((line) => line.includes(increment) && line.includes("Signup release") && line.includes("Claude Code claude-1") && line.includes("driving the signup release")), plan.text);
      assert.deepEqual((plan.data.sessions as { session: string; state: string }[]).map(({ session, state }) => ({ session, state })), [
        { session: "claude-1", state: "working" },
      ]);

      assert.equal((await agent.call("report", { contract, result: "red" })).isError, false);
      assert.deepEqual(await library.health(contract).then(({ reported, verified }) => [reported.state, verified.state]), ["failing", "not-checked"]);
      assert.equal((await agent.call("report", { contract, result: "green" })).isError, false);
      assert.deepEqual(await library.health(contract).then(({ reported, verified }) => [reported.state, verified.state]), ["passing", "not-checked"]);

      assert.equal((await agent.call("land", { capability })).isError, false);
      assert.equal((await agent.call("release", { increment })).isError, false);
      assert.deepEqual(await readClaims(log, project), [], "landing ended the claim");
      const landed = (await log.since(project, 0)).lines.filter((line) => line.kind === "landed");
      assert.deepEqual(landed.map((line) => line.session), ["claude-1"]);
    });
  });
});

test("6.102 land runs every claim check the parts it mounts contribute and is held while one names a problem; with the contributing part not named, the claim and its landing still work and the check is not run (ADR-1170 D2)", async () => {
  await withProject(async ({ folder, project, log }) => {
    await withTempDir(async (home) => {
      checksPlugin(home);
      await approveCheckout(folder, project, home);
      let capability = "";
      await withAgent(folder, claudeCode("claude-1", { setup: { storytreeHome: home } }), async (agent) => {
        const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
        capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
        assert.equal((await agent.call("claim", { capability, reason: "building the cart" })).isError, false);
        const held = await agent.call("land", { capability });
        assert.equal(held.isError, true, held.text);
        assert.match(held.text, new RegExp(`my hold keeps ${capability} back`));
        assert.equal((await readClaims(log, project)).length, 1, "the claim stays");
      });
      checksPlugin(home, false);
      await withAgent(folder, claudeCode("claude-1", { setup: { storytreeHome: home } }), async (agent) => {
        const landed = await agent.call("land", { capability });
        assert.equal(landed.isError, false, landed.text);
        assert.doesNotMatch(landed.text, /my hold/, "the plugin's claim check is not run");
        assert.deepEqual(await readClaims(log, project), [], "landing ended the claim");
      });
    });
  });
});

test("9.6 land names each planned contract of the capability that no numbered test in its story's package proves, and still lands", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      idOf(await agent.call("plan_contract", { capability, title: "Adds an item" }));
      idOf(await agent.call("plan_contract", { capability, title: "Refuses a sold-out item" }));
      const src = path.join(folder, "packages/shopping-cart/src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(folder, "packages/shopping-cart/package.json"), JSON.stringify({ name: "shopping-cart" }));
      writeFileSync(path.join(src, "cart.js"), "export const add = (a, b) => a + b;\n");
      writeFileSync(path.join(src, "cart.test.js"), 'import { test } from "node:test";\nimport { add } from "./cart.js";\ntest("1.1 adds", () => add(1, 2));\n');
      assert.equal((await agent.call("claim", { capability, reason: "building the cart" })).isError, false);

      const landed = await agent.call("land", { capability });
      assert.equal(landed.isError, false, landed.text);
      assert.match(landed.text, /1\.2 · Refuses a sold-out item/);
      assert.doesNotMatch(landed.text, /1\.1 · Adds an item/);
      assert.deepEqual(landed.data.untested, ["1.2 · Refuses a sold-out item"]);
    });
  });
});

test("9.24 land on a capability whose status is proposed names mark_built and the capability's id; once it is marked built, or its verified contracts have settled its status with the flag still on, land names neither (regression: checkbox run T17, 2026-11-04)", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      assert.equal((await agent.call("claim", { capability, reason: "building the cart" })).isError, false);
      const proposed = await agent.call("land", { capability });
      assert.equal(proposed.isError, false, proposed.text);
      assert.match(proposed.text, new RegExp(`mark_built.*${capability}`));
      assert.equal(proposed.data.proposed, true);

      assert.equal((await agent.call("mark_built", { capability, built: true })).isError, false);
      assert.equal((await agent.call("claim", { capability, reason: "building the cart again" })).isError, false);
      const built = await agent.call("land", { capability });
      assert.equal(built.isError, false, built.text);
      assert.doesNotMatch(built.text, /mark_built/);
      assert.equal(built.data.proposed, undefined);

      for (const [verdict, status] of [["passing", "healthy"], ["failing", "unhealthy"]] as const) {
        const settled = idOf(await agent.call("plan_capability", { story, title: `Settled ${status}`, ...FOUNDED }));
        const contract = idOf(await agent.call("plan_contract", { capability: settled, title: `Reads ${status}` }));
        await library.recordVerified(contract, verdict);
        const drawn = (await library.projectTree()).stories.flatMap((each) => each.capabilities).find((each) => each.id === settled);
        assert.deepEqual([drawn?.proposed, drawn?.status], [true, status]);
        assert.equal((await agent.call("claim", { capability: settled, reason: "building the cart" })).isError, false);
        const landed = await agent.call("land", { capability: settled });
        assert.equal(landed.isError, false, landed.text);
        assert.doesNotMatch(landed.text, /mark_built/, `verified ${verdict}`);
        assert.equal(landed.data.proposed, undefined, `verified ${verdict}`);
      }
    });
  });
});

test("9.19 land on a capability whose story has no package it can read in the checkout says it cannot see that story's tests and why, lists the planned contracts it could not check, and does not advise writing them", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      idOf(await agent.call("plan_contract", { capability, title: "Adds an item" }));
      assert.equal((await agent.call("claim", { capability, reason: "building the cart" })).isError, false);

      const landed = await agent.call("land", { capability });
      assert.equal(landed.isError, false, landed.text);
      assert.match(landed.text, /cannot see the tests of its story/);
      assert.match(landed.text, /no package/);
      assert.match(landed.text, /1\.1 · Adds an item/);
      assert.doesNotMatch(landed.text, /write each one's test/);
      assert.equal(landed.data.untested, undefined);
      assert.deepEqual(landed.data.unchecked, ["1.1 · Adds an item"]);
    });
  });
});

test("session-management 5.63 · land on a checkout whose code is only in languages the map cannot read says it cannot read the code, naming them and the ones it reads, not that the story has no package here", async () => {
  await withProject(async ({ folder }) => {
    mkdirSync(path.join(folder, "cmd"), { recursive: true });
    writeFileSync(path.join(folder, "cmd/main.go"), "package main\n");
    writeFileSync(path.join(folder, "schema.sql"), "create table cart (id int);\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      idOf(await agent.call("plan_contract", { capability, title: "Adds an item" }));
      assert.equal((await agent.call("claim", { capability, reason: "building the cart" })).isError, false);

      const landed = await agent.call("land", { capability });
      assert.equal(landed.isError, false, landed.text);
      assert.match(landed.text, /cannot read this project's code/);
      assert.match(landed.text, /Go and SQL/);
      assert.match(landed.text, /JavaScript, TypeScript and Python/);
      assert.match(landed.text, /1\.1 · Adds an item/);
      assert.doesNotMatch(landed.text, /no package|write each one's test/);
      assert.deepEqual(landed.data.unchecked, ["1.1 · Adds an item"]);
      assert.deepEqual(landed.data.unreadable, ["Go", "SQL"]);
    });
  });
});

test("9.21 land on a capability of an imported story reads its story's numbered tests in the folder this machine imports it from, naming only the planned contracts none of them carries", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = path.join(path.dirname(folder), "shop");
    mkdirSync(path.join(shop, "src"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    writeFileSync(path.join(shop, "src/cart.js"), "export const add = (a, b) => a + b;\n");
    writeFileSync(path.join(shop, "src/cart.test.js"), 'import { test } from "node:test";\nimport { add } from "./cart.js";\ntest("1.1 adds", () => add(1, 2));\n');
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const imported = await agent.call("import_project", { folder: "../shop" });
      assert.equal(imported.isError, false, imported.text);
      const [story] = imported.data.added as string[];
      const [capability] = (await library.list("capability")).filter((drawn) => drawn.fields.story === story).map((drawn) => drawn.id);
      idOf(await agent.call("plan_contract", { capability, title: "Adds an item" }));
      idOf(await agent.call("plan_contract", { capability, title: "Refuses a sold-out item" }));
      assert.equal((await agent.call("claim", { capability, reason: "fixing the cart" })).isError, false);

      const landed = await agent.call("land", { capability });
      assert.equal(landed.isError, false, landed.text);
      assert.doesNotMatch(landed.text, /cannot see the tests of its story/);
      assert.deepEqual(landed.data.untested, ["1.2 · Refuses a sold-out item"]);
    });
  });
});

test("9.7 plan_contract numbers a new contract past the numbers its capability's landed tests already carry, naming those no contract carries", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      const src = path.join(folder, "packages/shopping-cart/src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(folder, "packages/shopping-cart/package.json"), JSON.stringify({ name: "shopping-cart" }));
      writeFileSync(path.join(src, "cart.test.js"), 'import { test } from "node:test";\ntest("1.1 adds", () => {});\ntest("1.3 refuses a sold-out item", () => {});\n');

      const planned = await agent.call("plan_contract", { capability, title: "Removes an item" });
      assert.equal(planned.isError, false, planned.text);
      assert.match(planned.text, /1\.4 · Removes an item/);
      assert.match(planned.text, /Numbered tests 1\.1 and 1\.3 have no contract/, "the orphan tests are named, so the planner can choose one's number");
      assert.deepEqual(planned.data.orphans, ["1.1", "1.3"]);
      const kept = await agent.call("plan_contract", { capability, title: "1.1 · Adds an item" });
      assert.match(kept.text, /1\.1 · Adds an item/, "a landed test's own number is kept, so its contract can be planned");
    });
  });
});

test("9.13 plan_contract's reply counts the capability's other contracts that no numbered test carries yet and says to list them with focus, so one is built rather than planned again, in words a user's project knows (no lanes)", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      const src = path.join(folder, "packages/shopping-cart/src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(folder, "packages/shopping-cart/package.json"), JSON.stringify({ name: "shopping-cart" }));
      writeFileSync(path.join(src, "cart.test.js"), 'import { test } from "node:test";\ntest("1.1 adds", () => {});\n');
      await agent.call("plan_contract", { capability, title: "1.1 · Adds an item" });
      await agent.call("plan_contract", { capability, title: "Refuses a sold-out item" });
      const second = await agent.call("plan_contract", { capability, title: "Keeps the cart across visits" });
      assert.match(second.text, /1 other contract of this capability has no test yet\. If this one repeats it, retire it and build that one \(list it with `focus`/, second.text);

      const planned = await agent.call("plan_contract", { capability, title: "Removes an item" });
      assert.equal(planned.isError, false, planned.text);
      assert.match(planned.text, /1\.4 · Removes an item/);
      assert.match(planned.text, /2 other contracts of this capability have no test yet\. If this one repeats any of them, retire it and build that one \(list them with `focus`, select "cap:capability_\w+", down 1, kind contract\)\./, planned.text);
      assert.doesNotMatch(planned.text, /Refuses a sold-out item|Keeps the cart/, "the untested contracts are counted, not named");
      assert.doesNotMatch(planned.text, /lane/, "a user's project has no lanes");
      assert.deepEqual(planned.data.untested, ["1.2 · Refuses a sold-out item", "1.3 · Keeps the cart across visits"], "neither the tested contract nor the one just planned is in the data");
    });
  });
});

test("9.28 plan_contract names a test numbered for an untested contract that sits in a dependent story's package, saying it is not credited there and how to credit it", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      idOf(await agent.call("plan_story", { title: "Checkout", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      for (const name of ["shopping-cart", "checkout"]) mkdirSync(path.join(folder, `packages/${name}/src`), { recursive: true });
      writeFileSync(path.join(folder, "packages/shopping-cart/package.json"), JSON.stringify({ name: "shopping-cart" }));
      writeFileSync(path.join(folder, "packages/shopping-cart/src/cart.js"), "export const add = 1;\n");
      writeFileSync(path.join(folder, "packages/checkout/package.json"), JSON.stringify({ name: "checkout", dependencies: { "shopping-cart": "workspace:*" } }));
      writeFileSync(path.join(folder, "packages/checkout/src/checkout.test.js"), 'import { test } from "node:test";\nimport { add } from "shopping-cart";\ntest("1.1 · adds an item through checkout", () => add);\n');
      await agent.call("plan_contract", { capability, title: "1.1 · Adds an item" });

      const planned = await agent.call("plan_contract", { capability, title: "Removes an item" });
      assert.equal(planned.isError, false, planned.text);
      assert.match(planned.text, /test "1\.1 · adds an item through checkout" in packages\/checkout\/src\/checkout\.test\.js sits in another story's package/, planned.text);
      assert.match(planned.text, /prefix its title with shopping-cart/, planned.text);
      assert.deepEqual(planned.data.elsewhere, { "1.1 · Adds an item": [{ path: "packages/checkout/src/checkout.test.js", title: "1.1 · adds an item through checkout", prefix: "shopping-cart" }] });
    });
  });
});

test("9.13 · plan_contract on a capability whose untested contracts have many tests in other stories' packages counts them, names none, and keeps the new contract's id near the start", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      idOf(await agent.call("plan_story", { title: "Checkout", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      for (const name of ["shopping-cart", "checkout"]) mkdirSync(path.join(folder, `packages/${name}/src`), { recursive: true });
      writeFileSync(path.join(folder, "packages/shopping-cart/package.json"), JSON.stringify({ name: "shopping-cart" }));
      writeFileSync(path.join(folder, "packages/shopping-cart/src/cart.js"), "export const add = 1;\n");
      writeFileSync(path.join(folder, "packages/checkout/package.json"), JSON.stringify({ name: "checkout", dependencies: { "shopping-cart": "workspace:*" } }));
      writeFileSync(
        path.join(folder, "packages/checkout/src/checkout.test.js"),
        [
          'import { test } from "node:test";',
          'import { add } from "shopping-cart";',
          'test("1.1 · adds an item through checkout", () => add);',
          'test("1.1 · adds a second item through checkout", () => add);',
          'test("1.2 · refuses a sold-out item through checkout", () => add);',
          'test("1.3 · keeps the cart through checkout", () => add);',
          "",
        ].join("\n"),
      );
      await agent.call("plan_contract", { capability, title: "1.1 · Adds an item" });
      await agent.call("plan_contract", { capability, title: "1.2 · Refuses a sold-out item" });
      await agent.call("plan_contract", { capability, title: "1.3 · Keeps the cart across visits" });

      const planned = await agent.call("plan_contract", { capability, title: "Removes an item" });
      assert.equal(planned.isError, false, planned.text);
      assert.match(planned.text, /^Planned contract "1\.4 · Removes an item" \(contract_\w+\)/, planned.text);
      assert.ok(planned.text.indexOf(String(planned.data.id)) < 200, planned.text);
      assert.match(planned.text, /3 other contracts of this capability have no test yet/, planned.text);
      assert.doesNotMatch(planned.text, /not credited/, planned.text);
      assert.doesNotMatch(planned.text, /checkout\.test\.js|through checkout/, planned.text);
      const counted = planned.text.split(/(?<=\.) /).find((sentence) => /other stories' packages/.test(sentence) && /\b4\b/.test(sentence) && /\b3\b/.test(sentence) && /`focus`/.test(sentence));
      assert.ok(counted !== undefined, planned.text);
      assert.equal(planned.data.elsewhere, undefined);
    });
  });
});

test("9.10 plan_contract plans a contract whose title runs past 300 characters, adding an advisory line that quotes the card's definition of a contract; a shorter title gets none", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shopping cart", ...FOUNDED }));
      const capability = idOf(await agent.call("plan_capability", { story, title: "Adding", ...FOUNDED }));
      const long = await agent.call("plan_contract", { capability, title: `Adds an item ${"and keeps it ".repeat(23)}`.trim() });
      assert.equal(long.isError, false, long.text);
      assert.match(long.text, /Planned contract/);
      assert.match(long.text, /past 300 characters/);
      assert.ok(long.text.includes(CONTRACT_DEFINITION), long.text);
      assert.equal(long.data.long, true);
      const short = await agent.call("plan_contract", { capability, title: "Removes an item" });
      assert.ok(!short.text.includes(CONTRACT_DEFINITION), short.text);
      assert.equal(short.data.long, false);
    });
  });
});
