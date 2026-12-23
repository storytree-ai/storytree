import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { Library } from "@storytree/library";
import { claudeCode, idOf, withAgent, type Agent } from "../testing/agent.js";
import { git } from "@storytree/project-and-caller/testing/folders";
import { FOUNDED, withProject } from "../testing/tool-world.js";

async function reCutShop(folder: string, library: Library, agent: Agent) {
  git(folder, "init", "-b", "claude/re-cut");
  const story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
  const arc = idOf(await agent.call("plan_arc", { title: "Launch the shop", intent: "Sell", end_state: "Shoppers buy", stories: [story] }));
  const claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
  const receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
  const promise = idOf(await agent.call("plan_contract", { capability: claims, title: "A claim holds" }));
  const src = path.join(folder, "packages/shop/src");
  mkdirSync(path.join(src, "cart"), { recursive: true });
  writeFileSync(path.join(folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
  writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
  writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("5.1 a claim holds", () => add());\n');
  const increment = idOf(await agent.call("park_increment", { arc, title: "Re-cut claims", objective: "Renumber claims and nest receipts", body: "Red then green" }));
  const pendingNow = async () => (((await library.get(increment))?.fields as { pending?: { record: string; after?: Record<string, unknown> }[] }).pending ?? []).map(({ record, after }) => [record, after]);
  const hold = async () => {
    const held = await agent.call("claim", { increment, reason: "re-cutting claims" });
    assert.equal(held.isError, false, held.text);
  };
  const reCut = async () => {
    for (const [id, title] of [[claims, "5 · Claims"], [promise, "5.1 · A claim holds"]] as const) {
      const retitled = await agent.call("edit_plan", { id, title });
      assert.equal(retitled.isError, false, retitled.text);
    }
    assert.deepEqual(await pendingNow(), [[claims, { title: "5 · Claims" }], [promise, { title: "5.1 · A claim holds" }]], "the re-cut waits on the increment");
  };
  return { story, claims, receipts, promise, increment, pendingNow, hold, reCut };
}

test("9.57 edit_plan's parent, under a claimed increment whose pending retitle gives the parent the number its tests carry, waits on that increment with the live plan unchanged; with live: true it is refused for want of a level and nothing is written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { claims, receipts, promise, increment, pendingNow, hold, reCut } = await reCutShop(folder, library, agent);
      await hold();
      await reCut();
      const retitles = await pendingNow();
      const live = async () => [await library.get(receipts), await library.get(claims), await library.get(promise)];
      const before = await live();
      const history = await library.history({ id: receipts });

      const refused = await agent.call("edit_plan", { id: receipts, parent: claims, live: true });
      assert.equal(refused.isError, true, refused.text);
      assert.ok(refused.text.includes(`${claims} has no folder with its own entry file`), `judged by the live plan: ${refused.text}`);
      assert.deepEqual(await library.history({ id: receipts }), history, "nothing was written");
      assert.deepEqual(await pendingNow(), retitles, "nor pended");

      const nested = await agent.call("edit_plan", { id: receipts, parent: claims });

      assert.equal(nested.isError, false, nested.text);
      assert.match(nested.text, new RegExp(`pending on increment ${increment}`), nested.text);
      assert.deepEqual(await pendingNow(), [...retitles, [receipts, { parent: claims }]]);
      assert.deepEqual(await live(), before, "the live plan is unchanged");
    });
  });
});

test("9.57 plan_capability, under a claimed increment whose pending retitle gives the parent the number its tests carry, plans the capability inside that parent", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story, claims, hold, reCut } = await reCutShop(folder, library, agent);
      await hold();
      await reCut();

      const child = await agent.call("plan_capability", { story, title: "Cart lines", parent: claims, ...FOUNDED });

      assert.equal(child.isError, false, child.text);
      assert.equal(((await library.get(idOf(child)))?.fields as { parent?: string }).parent, claims);
      assert.equal(((await library.get(claims))?.fields as { title?: string }).title, "1 · Claims", "the parent's retitle still waits");
    });
  });
});

test("9.57 edit_plan's parent, under a claimed increment on which the capability's move to the parent's story is pending, waits on that increment with the live plan unchanged", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { receipts, increment, pendingNow, hold } = await reCutShop(folder, library, agent);
      const billing = idOf(await agent.call("plan_story", { title: "Billing", ...FOUNDED }));
      const invoices = idOf(await agent.call("plan_capability", { story: billing, title: "Invoices", ...FOUNDED }));
      const totals = idOf(await agent.call("plan_capability", { story: billing, title: "7 · Totals", ...FOUNDED }));
      const src = path.join(folder, "packages/billing/src");
      mkdirSync(path.join(src, "invoice"), { recursive: true });
      writeFileSync(path.join(folder, "packages/billing/package.json"), JSON.stringify({ name: "@x/billing", type: "module" }));
      writeFileSync(path.join(src, "invoice/index.ts"), "export const draw = () => 3;\n");
      writeFileSync(path.join(src, "invoices.test.ts"), 'import { draw } from "./invoice/index.js";\ntest("1.1 an invoice is drawn", () => draw());\n');
      const nestedLive = await agent.call("edit_plan", { id: totals, parent: invoices });
      assert.equal(nestedLive.isError, false, `the parent's level is in the live code: ${nestedLive.text}`);
      await hold();
      const moved = await agent.call("edit_plan", { id: receipts, story: billing });
      assert.equal(moved.isError, false, moved.text);
      assert.deepEqual(await pendingNow(), [[receipts, { story: billing }]], "the move waits on the increment");
      const before = await library.get(receipts);

      const nested = await agent.call("edit_plan", { id: receipts, parent: invoices });

      assert.equal(nested.isError, false, nested.text);
      assert.match(nested.text, new RegExp(`pending on increment ${increment}`), nested.text);
      assert.deepEqual(await pendingNow(), [[receipts, { story: billing, parent: invoices }]]);
      assert.deepEqual(await library.get(receipts), before, "the live plan is unchanged");
    });
  });
});
