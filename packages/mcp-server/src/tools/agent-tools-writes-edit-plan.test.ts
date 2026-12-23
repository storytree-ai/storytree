import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { connect, type Library } from "@storytree/library";
import { claim } from "@storytree/session-management";
import { claudeCode, codex, idOf, withAgent, type Agent } from "../testing/agent.js";
import { countingStore, longHistory } from "@storytree/project-and-caller/testing/egress";
import { git } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, placeTestServer, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { FOUNDED, planned, withProject } from "../testing/tool-world.js";

test("9.45 plan_capability and edit_plan take a parent whose code, read from the project's code survey, has a folder with its own entry file, and refuse one whose code has none, naming the rule, with nothing written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
      const claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
      const pricing = idOf(await agent.call("plan_capability", { story, title: "Pricing", ...FOUNDED }));
      const receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
      const src = path.join(folder, "packages/shop/src");
      mkdirSync(path.join(src, "cart"), { recursive: true });
      writeFileSync(path.join(folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
      writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
      writeFileSync(path.join(src, "price.ts"), "export const price = () => 2;\n");
      writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
      writeFileSync(path.join(src, "pricing.test.ts"), 'import { price } from "./price.js";\ntest("2.1 a price holds", () => price());\n');
      const parentOf = async (id: string) => ((await library.get(id))?.fields as { parent?: string } | undefined)?.parent;
      const count = async () => (await library.projectTree()).stories[0]!.capabilities.length;

      const child = await agent.call("plan_capability", { story, title: "Cart lines", parent: claims, ...FOUNDED });
      assert.equal(child.isError, false, child.text);
      assert.equal(await parentOf(idOf(child)), claims, "planned under a parent whose code has src/cart with its own index.ts");
      const moved = await agent.call("edit_plan", { id: receipts, parent: claims });
      assert.equal(moved.isError, false, moved.text);
      assert.equal(await parentOf(receipts), claims, "corrected to sit under it");

      const planned = await count();
      const history = await library.history({ id: receipts });
      for (const refused of [
        await agent.call("plan_capability", { story, title: "Discounts", parent: pricing, ...FOUNDED }),
        await agent.call("edit_plan", { id: receipts, parent: pricing }),
      ]) {
        assert.equal(refused.isError, true, refused.text);
        assert.ok(refused.text.includes(pricing), `the refusal names the parent: ${refused.text}`);
        assert.match(refused.text, /entry file/, "and the rule: a folder with its own entry file");
        assert.match(refused.text, /nested package/, "or a nested package");
      }
      assert.equal(await count(), planned, "no capability was planned");
      assert.deepEqual(await library.history({ id: receipts }), history, "nor the correction written");
    });
  });
});

test("9.45 plan_capability and edit_plan run from a git worktree read that worktree's branch: a parent whose folder with its own entry file is committed on the branch, not on main, takes the nest there, though from main both are refused", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = (root: string) => path.join(root, "packages/shop");
    mkdirSync(path.join(shop(folder), "src"), { recursive: true });
    writeFileSync(path.join(shop(folder), "package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
    writeFileSync(path.join(shop(folder), "src/claim.ts"), "export const add = () => 1;\n");
    writeFileSync(path.join(shop(folder), "src/claims.test.ts"), 'import { add } from "./claim.js";\ntest("1.1 a claim holds", () => add());\n');
    git(folder, "init", "-b", "main");
    git(folder, "add", ".");
    git(folder, "-c", "commit.gpgsign=false", "commit", "-m", "Shop with flat claims");
    const lane = path.join(path.dirname(folder), "lane");
    git(folder, "worktree", "add", "-b", "claude/cart", lane);
    mkdirSync(path.join(shop(lane), "src/cart"), { recursive: true });
    writeFileSync(path.join(shop(lane), "src/cart/index.ts"), "export const add = () => 1;\n");
    writeFileSync(path.join(shop(lane), "src/claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
    git(lane, "add", ".");
    git(lane, "-c", "commit.gpgsign=false", "commit", "-m", "Claims gets src/cart with its own index.ts");
    const parentOf = async (id: string) => ((await library.get(id))?.fields as { parent?: string } | undefined)?.parent;

    let story = "";
    let claims = "";
    let receipts = "";
    await withAgent(folder, claudeCode("claude-main"), async (agent) => {
      story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
      claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
      receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
      for (const refused of [
        await agent.call("plan_capability", { story, title: "Cart lines", parent: claims, ...FOUNDED }),
        await agent.call("edit_plan", { id: receipts, parent: claims }),
      ]) {
        assert.equal(refused.isError, true, refused.text);
        assert.match(refused.text, /entry file/, `main's claims code is one flat file: ${refused.text}`);
      }
      assert.equal(await parentOf(receipts), undefined);
    });

    await withAgent(lane, claudeCode("claude-lane"), async (agent) => {
      const child = await agent.call("plan_capability", { story, title: "Cart lines", parent: claims, ...FOUNDED });
      assert.equal(child.isError, false, child.text);
      assert.equal(await parentOf(idOf(child)), claims, "planned under claims, whose src/cart/index.ts the worktree's branch adds");
      const moved = await agent.call("edit_plan", { id: receipts, parent: claims });
      assert.equal(moved.isError, false, moved.text);
      assert.equal(await parentOf(receipts), claims, "nested under claims from the worktree");
    });
  });
});

test("9.45 edit_plan's parent for a capability planned before the increment the session holds on a branch waits pending on that increment, as any other field does, the live plan unchanged, and its reply says so", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/cart-lines");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
      const arc = idOf(await agent.call("plan_arc", { title: "Launch the shop", intent: "Sell", end_state: "Shoppers buy", stories: [story] }));
      const claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
      const receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
      const src = path.join(folder, "packages/shop/src");
      mkdirSync(path.join(src, "cart"), { recursive: true });
      writeFileSync(path.join(folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
      writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
      writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
      const increment = idOf(await agent.call("park_increment", { arc, title: "Cart lines", objective: "Nest receipts", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the cart lines" })).isError, false);
      const held = await agent.call("edit_plan", { id: receipts, description: "What the shopper keeps" });
      assert.match(held.text, new RegExp(`pending on increment ${increment}`), "an ordinary edit waits as a pending change");

      const moved = await agent.call("edit_plan", { id: receipts, parent: claims });
      assert.equal(moved.isError, false, moved.text);
      assert.match(moved.text, new RegExp(`pending on increment ${increment}`), moved.text);
      assert.equal("parent" in (((await library.get(receipts))?.fields ?? {}) as object), false, "the live capability is not nested");
      const pending = ((await library.get(increment))?.fields as { pending?: { record: string; after?: Record<string, unknown> }[] }).pending ?? [];
      assert.deepEqual(pending.map(({ record, after }) => [record, after]), [[receipts, { description: "What the shopper keeps", parent: claims }]], "the increment's pending change carries the parent");
    });
  });
});

test("9.46 edit_plan clears a capability's parent with parent \"none\": while the session holds an increment on a branch the clear waits pending on it, and with live: true it goes at once in the live plan, where show_plan lists it unindented as a top capability", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/cart-lines");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Shop", ...FOUNDED }));
      const arc = idOf(await agent.call("plan_arc", { title: "Launch the shop", intent: "Sell", end_state: "Shoppers buy", stories: [story] }));
      const claims = idOf(await agent.call("plan_capability", { story, title: "Claims", ...FOUNDED }));
      const receipts = idOf(await agent.call("plan_capability", { story, title: "Receipts", ...FOUNDED }));
      const src = path.join(folder, "packages/shop/src");
      mkdirSync(path.join(src, "cart"), { recursive: true });
      writeFileSync(path.join(folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
      writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
      writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
      const increment = idOf(await agent.call("park_increment", { arc, title: "Cart lines", objective: "Unnest receipts", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the cart lines" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: receipts, parent: claims, live: true })).isError, false);
      const node = async () => (await library.projectTree()).stories[0]!.capabilities.find(({ id }) => id === receipts)!;
      assert.equal((await node()).parent, claims, "nested first");

      const held = await agent.call("edit_plan", { id: receipts, parent: "none" });
      assert.equal(held.isError, false, held.text);
      assert.match(held.text, new RegExp(`pending on increment ${increment}`), held.text);
      assert.equal((await node()).parent, claims, "the live plan keeps the parent while the clear waits");
      const pending = ((await library.get(increment))?.fields as { pending?: { record: string; after?: Record<string, unknown> }[] }).pending ?? [];
      assert.deepEqual(pending.map(({ record, after }) => [record, after]), [[receipts, { parent: null }]]);

      const cleared = await agent.call("edit_plan", { id: receipts, parent: "none", live: true });
      assert.equal(cleared.isError, false, cleared.text);
      assert.equal("parent" in (await node()), false, "the live plan's capability has no parent");
      assert.equal("parent" in (((await library.get(receipts))?.fields ?? {}) as object), false, "its stored parent is gone");

      const shown = (await agent.call("show_plan")).text.split("\n").flatMap((line) => {
        const found = /^( *)Capability .*\((capability_[0-9a-f]{12})\):/.exec(line);
        return found === null ? [] : [[found[1]!.length, found[2]!] as const];
      });
      assert.deepEqual(shown, [[2, claims], [2, receipts]], "both listed as top capabilities of the story");
    });
  });
});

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

test("9.8 edit_plan sets and clears an arc's priority, refusing anything but a whole number of 1 or more or \"none\" with nothing written, and show_plan lists arcs by it, 1 first (ADR-0963)", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc: unranked } = await planned(agent);
      const ranked = idOf(await agent.call("plan_arc", { title: "Ranked arc", intent: "Go first", end_state: "Done first" }));
      const set = await agent.call("edit_plan", { id: ranked, priority: 2 });
      assert.equal(set.isError, false, set.text);
      assert.equal(((await library.get(ranked))?.fields as { priority?: number } | undefined)?.priority, 2);

      const history = await library.history({ id: ranked });
      for (const wrong of [0, 1.5, "first"]) assert.equal((await agent.call("edit_plan", { id: ranked, priority: wrong })).isError, true, `priority ${wrong} was taken`);
      assert.deepEqual(await library.history({ id: ranked }), history, "nothing was written");

      const plan = await agent.call("show_plan");
      const arcLines = plan.text.split("\n").filter((line) => line.startsWith("Arc "));
      assert.deepEqual(arcLines.map((line) => [ranked, unranked].find((id) => line.includes(id))), [ranked, unranked], plan.text);
      assert.match(arcLines[0]!, /priority 2/);

      assert.equal((await agent.call("edit_plan", { id: ranked, priority: "none" })).isError, false);
      assert.equal(((await library.get(ranked))?.fields as { priority?: number } | undefined)?.priority, undefined);
    });
  });
});

test("9.49 · edit_plan sets an arc's rules and an increment's rules, replacing those they had and keeping their other fields, and rules \"none\" leaves each with no rules field", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const increment = (await library.addIncrement({ arc, title: "Mailer", objective: "Send mail", body: "Red then green" })).id;
      const fieldsOf = async (id: string) => (await library.get(id))?.fields as Record<string, unknown>;
      const intent = (await fieldsOf(arc)).intent;

      for (const [id, first, second] of [
        [arc, "Cold rebuild: read nothing of 0.2's code.", "Cold rebuild, and no new dependencies."],
        [increment, "Mail goes through the outbox only.", "Mail goes through the outbox, retried twice."],
      ] as const) {
        const set = await agent.call("edit_plan", { id, rules: first });
        assert.equal(set.isError, false, set.text);
        assert.equal((await fieldsOf(id)).rules, first);
        const replaced = await agent.call("edit_plan", { id, rules: second });
        assert.equal(replaced.isError, false, replaced.text);
        assert.equal((await fieldsOf(id)).rules, second);
      }
      assert.deepEqual([(await fieldsOf(arc)).intent, (await fieldsOf(increment)).body], [intent, "Red then green"], "setting the rules keeps the other fields");

      for (const id of [arc, increment]) {
        const cleared = await agent.call("edit_plan", { id, rules: "none" });
        assert.equal(cleared.isError, false, cleared.text);
        const fields = await fieldsOf(id);
        assert.equal("rules" in fields, false, JSON.stringify(fields));
      }
    });
  });
});

test("9.50 · edit_plan sets the default rules an increment leaves out (leaves_out), in the order given, replacing the list it had and keeping its other fields, and an empty leaves_out leaves it with no leavesOut field", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const principle = async (title: string) => (await library.writeKnowledge("principle", { title, description: `${title}, in one line.`, statement: "S.", why: "W.", howToApply: "H." })).id;
      const slowGrowth = await principle("Slow growth");
      const minimumToRed = await principle("Minimum test to red");
      const plainLanguage = await principle("Plain language first");
      await library.writeKnowledge("agent", { title: "builder", description: "The builder.", oneLine: "The builder.", role: "R.", outcome: "O.", context: [plainLanguage], tools: "T.", workflow: "W.", rules: [slowGrowth, minimumToRed, plainLanguage] });
      const increment = (await library.addIncrement({ arc, title: "Mailer", objective: "Send mail", body: "Red then green" })).id;
      const fieldsOf = async () => (await library.get(increment))?.fields as Record<string, unknown>;

      const set = await agent.call("edit_plan", { id: increment, leaves_out: [minimumToRed, slowGrowth] });
      assert.equal(set.isError, false, set.text);
      assert.deepEqual((await fieldsOf()).leavesOut, [minimumToRed, slowGrowth]);
      const replaced = await agent.call("edit_plan", { id: increment, leaves_out: [plainLanguage] });
      assert.equal(replaced.isError, false, replaced.text);
      assert.deepEqual([(await fieldsOf()).leavesOut, (await fieldsOf()).body], [[plainLanguage], "Red then green"], "the list is replaced and the body kept");

      const cleared = await agent.call("edit_plan", { id: increment, leaves_out: [] });
      assert.equal(cleared.isError, false, cleared.text);
      const fields = await fieldsOf();
      assert.equal("leavesOut" in fields, false, JSON.stringify(fields));
    });
  });
});

test("10.10 edit_plan refuses an increment's capabilities list a capability already on the list of another live session's claimed increment, naming that increment and its holder, with nothing written; the same session's own lists, and a list whose increment is released, are not refused (ADR-0949 D2)", async () => {
  await withProject(async ({ folder, library }) => {
    const capabilitiesOf = async (id: string) => ((await library.get(id))?.fields as { capabilities?: string[] }).capabilities;
    let theirs = "";
    let capability = "";
    let arc = "";
    let mine = "";
    let own = "";
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      ({ arc, capability } = await planned(agent));
      theirs = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: theirs, reason: "driving the email form" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: theirs, capabilities: [capability] })).isError, false);
      own = idOf(await agent.call("park_increment", { arc, title: "Form polish", objective: "Polish it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: own, reason: "polishing the form" })).isError, false);
      const shared = await agent.call("edit_plan", { id: own, capabilities: [capability] });
      assert.equal(shared.isError, false, `a session's own two lists may share: ${shared.text}`);
    });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      mine = idOf(await agent.call("park_increment", { arc, title: "Form copy", objective: "Reword it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: mine, reason: "rewording the form" })).isError, false);
      const history = await library.history({ id: mine });
      const refused = await agent.call("edit_plan", { id: mine, capabilities: [capability] });
      assert.equal(refused.isError, true, refused.text);
      assert.ok(refused.text.includes(theirs) && refused.text.includes("claude-1") && refused.text.includes(capability), refused.text);
      assert.deepEqual(await library.history({ id: mine }), history, "nothing was written");
    });
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      for (const increment of [theirs, own]) assert.equal((await agent.call("release", { increment })).isError, false);
    });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      const allowed = await agent.call("edit_plan", { id: mine, capabilities: [capability] });
      assert.equal(allowed.isError, false, allowed.text);
      assert.deepEqual(await capabilitiesOf(mine), [capability]);
    });
  });
});

test("10.10 edit_plan with project <another> refuses an increment's capabilities list a capability already on the list of an increment another live session holds in that project's library, naming it and its holder, with nothing written, called from a folder whose project is not that one (ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const productName = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      const arc = (await product.createArc({ title: "Launch v1", intent: "Ship sign-up", endState: "Visitors sign up" })).id;
      const story = await product.addStory({ title: "Sign up" });
      const form = await product.addCapability({ story: story.id, title: "Form" });
      const theirs = await product.addIncrement({ arc, title: "Email form", objective: "Build it", body: "Red then green", capabilities: [form.id] } as never);
      const mine = await product.addIncrement({ arc, title: "Form copy", objective: "Reword it", body: "Red then green" });
      assert.equal((await claim({ log, library: product, project: productName, session: "claude-1", harness: "claude-code" }, theirs.id, "driving the email form")).ok, true);
      await withAgent(folder, codex("codex-1"), async (agent) => {
        const history = await product.history({ id: mine.id });
        const refused = await agent.call("edit_plan", { id: mine.id, capabilities: [form.id], project: productName });
        assert.equal(refused.isError, true, refused.text);
        assert.match(refused.text, new RegExp(`${form.id} is already on the capabilities list of ${theirs.id}, which .*session claude-1 holds \\(driving the email form\\)`));
        assert.deepEqual(await product.history({ id: mine.id }), history, "nothing was written");
      });
    } finally {
      await storytree.close();
      await dropTestProjects([productName]);
    }
  });
});

test("10.19 edit_plan takes a capability off an increment's list though one it keeps is on the list of another live session's claimed increment: only the capabilities an edit adds are checked (ADR-0949 D2)", async () => {
  await withProject(async ({ folder, library }) => {
    let arc = "";
    let capability = "";
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      ({ arc, capability } = await planned(agent));
      const theirs = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: theirs, reason: "driving the email form" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: theirs, capabilities: [capability] })).isError, false);
    });
    const story = ((await library.get(capability))?.fields as { story: string }).story;
    const copy = await library.addCapability({ story, title: "Copy" });
    const mine = await library.addIncrement({ arc, title: "Form copy", objective: "Reword it", body: "…" });
    await library.editIncrement(mine.id, { capabilities: [capability, copy.id] });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      const dropped = await agent.call("edit_plan", { id: mine.id, capabilities: [capability] });
      assert.equal(dropped.isError, false, `dropping a capability adds none to check: ${dropped.text}`);
      assert.deepEqual(((await library.get(mine.id))?.fields as { capabilities?: string[] }).capabilities, [capability]);
    });
  });
});

test("10.14 edit_plan lets the session holding a capability's claim list it, though a lane that backed off from that claim left it on its own claimed increment's list", async () => {
  await withProject(async ({ folder, library }) => {
    let arc = "";
    let capability = "";
    let mine = "";
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      ({ arc, capability } = await planned(agent));
      mine = idOf(await agent.call("park_increment", { arc, title: "Short phone claims step", objective: "Fit it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: mine, reason: "fitting the claims step" })).isError, false);
      assert.equal((await agent.call("claim", { capability, reason: "editing the pages" })).isError, false);
    });
    await withAgent(folder, codex("codex-1"), async (agent) => {
      const theirs = idOf(await agent.call("park_increment", { arc, title: "Checkout copy", objective: "Reword it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment: theirs, reason: "rewording checkout" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: theirs, capabilities: [capability] })).isError, false);
      assert.equal((await agent.call("claim", { capability, reason: "rewording checkout" })).isError, true, "the lane backs off, its list left as it was");
    });
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const listed = await agent.call("edit_plan", { id: mine, capabilities: [capability] });
      assert.equal(listed.isError, false, listed.text);
      assert.deepEqual(((await library.get(mine))?.fields as { capabilities?: string[] }).capabilities, [capability]);
    });
  });
});

test("6.39 a tool call's reads do not grow with the log's length: the same calls (show the plan, claim, read the context, release) take about as much from the store in a project whose log holds weeks of history as in one whose log holds an hour's", { timeout: 120_000 }, async (t) => {
  const taken: number[] = [];
  let history = 0;
  for (const long of [false, true]) {
    const which = long ? "weeks of log" : "an hour of log";
    await withProject(async ({ folder, project, library, log }) => {
      let emailForm = "";
      await t.test(`${which}: the project and its log are written`, async () => {
        const story = await library.addStory({ title: "Visitor can sign up" });
        emailForm = (await library.addCapability({ title: "Email form", story: story.id })).id;
        for (const session of ["cc-1", "cc-2"]) {
          await log.append(project, { session, harness: "claude-code", source: "hook", folder, kind: "session-started", how: "startup", transcript: path.join(folder, `${session}.jsonl`) });
          await log.append(project, { session, harness: "claude-code", source: "hook", folder, kind: "command-run", command: "pnpm test", call: `${session}-call` });
        }
        if (long) history = await longHistory(project, folder, 400, hostname().trim());
      });
      const store = await countingStore();
      try {
        await t.test(`${which}: the calls answer through a counting store`, async () => {
          const dataDir = path.join(folder, "..", "counted", "pgdata");
          mkdirSync(path.dirname(dataDir), { recursive: true });
          placeTestServer(dataDir, { port: store.port });
          await approveCheckout(folder, project, path.dirname(dataDir));
          await withAgent(folder, claudeCode("cc-1", { dataDir }), async (agent) => {
            for (const [tool, args] of [["show_plan", {}], ["claim", { capability: emailForm, reason: "building it" }], ["read_context", {}], ["release", { capability: emailForm }]] as const) {
              const answer = await agent.call(tool, args);
              assert.equal(answer.isError, false, `${tool}: ${answer.text}`);
            }
          });
        });
        await t.test(`${which}: the store goes quiet`, async () => {
          await store.settled(500, 30_000);
          taken.push(store.received());
        });
      } finally {
        await store.close();
      }
    });
  }
  assert.ok(history > 20_000_000, `the long history is weeks' worth: ${history} bytes`);
  assert.ok(taken[1]! - taken[0]! < 128 * 1024, `the calls took ${taken[0]} bytes from a short log and ${taken[1]} from one ${history} bytes longer: no more than 128 KiB apart`);
});

test("9.9 edit_plan and retire_from_plan, under an increment's claim, hold a change to a record planned before it (an edge's retirement too) as a pending change on the increment, leaving the live record alone (ADR-0966 D1; the rule itself is 10.29's)", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/address-form");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const contract = idOf(await agent.call("plan_contract", { capability, title: "Accepts a valid address" }));
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: capability }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Address form", objective: "Rename it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the address form" })).isError, false);
      const live = await library.get(capability);

      const edited = await agent.call("edit_plan", { id: capability, title: "Address form", description: "Where they type it" });
      assert.equal(edited.isError, false, edited.text);
      assert.match(edited.text, new RegExp(`pending on increment ${increment}`));
      const retired = await agent.call("retire_from_plan", { id: contract, reason: "overtaken by the address form" });
      assert.equal(retired.isError, false, retired.text);
      assert.match(retired.text, new RegExp(`pending on increment ${increment}`));
      assert.deepEqual(await library.get(capability), live, "the live capability is left alone");
      assert.notEqual(await library.get(contract), null, "the contract is still live");
      const unlinked = await agent.call("retire_from_plan", { id: edge, reason: "the link reads the form some other way" });
      assert.equal(unlinked.isError, false, unlinked.text);
      assert.match(unlinked.text, new RegExp(`pending on increment ${increment}`), "an edge's retirement waits as a capability's does");
      assert.notEqual(await library.get(edge), null, "the edge is still live");
      const pending = ((await library.get(increment))?.fields as { pending?: { record: string; after?: unknown; retire?: string }[] }).pending;
      assert.deepEqual(pending?.map(({ record, after, retire }) => [record, after, retire]), [
        [capability, { title: "Address form", description: "Where they type it" }, undefined],
        [contract, undefined, "overtaken by the address form"],
        [edge, undefined, "the link reads the form some other way"],
      ]);
    });
  });
});

test("library 4.62 · plan_edge, under an increment's claim holding a pending retire of an edge, plans that edge's reverse, leaving the retired edge live; the reverse of an edge with no retire pending is refused as a loop", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/reverse-link");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const welcome = idOf(await agent.call("plan_capability", { story, title: "Welcome email", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: capability }));
      assert.equal((await agent.call("plan_edge", { from: welcome, to: capability })).isError, false);
      const increment = idOf(await agent.call("park_increment", { arc, title: "Form reads the link", objective: "Reverse the link", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "reversing the link" })).isError, false);
      const unlinked = await agent.call("retire_from_plan", { id: edge, reason: "the form depends on the link instead" });
      assert.match(unlinked.text, new RegExp(`pending on increment ${increment}`));

      const reversed = await agent.call("plan_edge", { from: capability, to: link });
      assert.equal(reversed.isError, false, reversed.text);
      assert.match(reversed.text, new RegExp(`^Planned edge edge_[0-9a-f]+: ${capability} depends on ${link}\\.`));
      assert.deepEqual((await library.get(idOf(reversed)))?.fields, { from: capability, to: link });
      assert.deepEqual((await library.get(edge))?.fields, { from: link, to: capability }, "the retired edge is still live until the branch merges");

      const looped = await agent.call("plan_edge", { from: capability, to: welcome });
      assert.equal(looped.isError, true, looped.text);
      assert.match(looped.text, new RegExp(`dependency loop between capabilities: ${capability} → ${welcome} → ${capability}`));
      const edges = (await library.projectTree()).stories.flatMap((node) => node.edges ?? []);
      assert.deepEqual(edges.filter(({ from }) => from === capability).map(({ to }) => to), [link], "the refused edge is not written");
    });
  });
});

test("9.9 edit_plan with project <another>, under an increment's claim in that project's library on a branch, holds a change to a record planned before it as a pending change on that increment, leaving the live record alone, called from a folder whose project is not that one (ADR-0966 D1, ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const productName = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      const arc = (await product.createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" })).id;
      const story = await product.addStory({ title: "Sign up" });
      const form = await product.addCapability({ story: story.id, title: "Form" });
      const increment = (await product.addIncrement({ arc, title: "Address form", objective: "Rename it", body: "Red then green" })).id;
      assert.equal((await claim({ log, library: product, project: productName, session: "claude-1", harness: "claude-code", branch: "claude/address-form" }, increment, "driving the address form")).ok, true);
      const live = await product.get(form.id);
      await withAgent(folder, claudeCode("claude-1"), async (agent) => {
        const edited = await agent.call("edit_plan", { id: form.id, description: "Where they type it", project: productName });
        assert.equal(edited.isError, false, edited.text);
        assert.match(edited.text, new RegExp(`pending on increment ${increment}`), edited.text);
      });
      assert.deepEqual(await product.get(form.id), live, "the live capability is left alone");
      const pending = ((await product.get(increment))?.fields as { pending?: { record: string; after?: unknown }[] }).pending;
      assert.deepEqual(pending?.map(({ record, after }) => [record, after]), [[form.id, { description: "Where they type it" }]]);
    } finally {
      await storytree.close();
      await dropTestProjects([productName]);
    }
  });
});

test("9.22 edit_plan with live: true, under an increment's claim, corrects a story, capability or contract in the live plan, writing no pending change on the increment, and the session still holds its increment, so the pool never takes it in a release gap (ADR-0966 D1's note)", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const mail = idOf(await agent.call("plan_capability", { story, title: "Mail", ...FOUNDED }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Address form", objective: "Rename it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the address form" })).isError, false);

      const edited = await agent.call("edit_plan", { id: capability, depends_on: [mail], live: true });
      assert.equal(edited.isError, false, edited.text);
      assert.doesNotMatch(edited.text, /pending/);
      assert.deepEqual(await library.dependsOn(capability), [mail], "the live capability is corrected");
      assert.deepEqual(((await library.get(increment))?.fields as { pending?: unknown[] }).pending ?? [], [], "nothing waits on the increment");
      await withAgent(folder, claudeCode("claude-2"), async (other) => {
        assert.equal((await other.call("claim", { increment, reason: "taking it in a gap" })).isError, true, "the increment is still held");
      });
    });
  });
});

test("9.25 park_increment naming a capability another open increment lists is refused, naming that increment and its arc, with nothing written; edit_plan newly listing it on an increment is not refused, and says that increment, its title and its arc in a notice that the edit is saved", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, capability } = await planned(agent);
      const first = idOf(await agent.call("park_increment", { arc, title: "Route the form", objective: "Route it", body: "Red then green", capabilities: [capability] }));
      const before = await library.history();
      const refused = await agent.call("park_increment", { arc, title: "Route the form again", objective: "Route it", body: "Red then green", capabilities: [capability] });
      assert.equal(refused.isError, true, refused.text);
      assert.ok(refused.text.includes(first) && refused.text.includes(arc) && refused.text.includes(capability), refused.text);
      assert.deepEqual(await library.history(), before, "nothing was written");

      const second = idOf(await agent.call("park_increment", { arc, title: "Route the checks", objective: "Route them", body: "Red then green" }));
      const told = await agent.call("edit_plan", { id: second, capabilities: [capability] });
      assert.equal(told.isError, false, told.text);
      assert.deepEqual(((await library.get(second))?.fields as { capabilities?: string[] }).capabilities, [capability], "the edit is written");
      const [, line, ...more] = told.text.split("\n");
      assert.ok(more.length === 0 && line !== undefined && line.includes(first) && line.includes("Route the form") && line.includes(arc) && line.includes(capability), told.text);
      assert.ok(line.includes("your edit is saved") && !refused.text.includes(line.replace(/\.$/, "")), `the notice says the edit saved, worded apart from the park's refusal: ${told.text}`);

      const again = await agent.call("edit_plan", { id: second, capabilities: [capability], title: "Route the checks and form" });
      assert.equal(again.text.split("\n").length, 1, `a capability it already listed is not told of again: ${again.text}`);
    });
  });
});

test("9.17 plan_capability, under an increment's claim, judges the story's capability numbers as that increment's pending changes would leave it: a number a pending move out of the story frees is given, and one a pending move into the story brings is refused", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/address-form");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability } = await planned(agent);
      const reset = idOf(await agent.call("plan_story", { title: "Visitor can reset a password", ...FOUNDED }));
      const link = idOf(await agent.call("plan_capability", { story: reset, title: "Reset link", ...FOUNDED }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Swap the forms", objective: "Move them", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "swapping the forms" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: capability, story: reset, title: "2 · Email form" })).isError, false);
      assert.equal((await agent.call("edit_plan", { id: link, story, title: "2 · Reset link" })).isError, false);

      const freed = await agent.call("plan_capability", { story, title: "1 · Magic link", ...FOUNDED });
      assert.equal(freed.isError, false, freed.text);
      assert.equal((await library.get(idOf(freed)))?.fields["title" as never], "1 · Magic link", "the number the pending move frees is given");
      const taken = await agent.call("plan_capability", { story, title: "2 · Passkey", ...FOUNDED });
      assert.equal(taken.isError, true, "the number a pending move brings into the story is taken");
      assert.match(taken.text, new RegExp(`capability number 2 is taken: ${link}`));
      assert.equal((await library.get(capability))?.fields["story" as never], story, "the live plan is unchanged");
    });
  });
});

test("9.54 · edit_plan's append_body on an increment adds the text after its stored body, keeping it word for word; empty text is refused with nothing written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const body = "Red first.\n\n- one\n- two\n\nThen green, `kept` as typed.";
      const added = "Residue:\n\n1. the first  point\n2. the second";
      const increment = (await library.addIncrement({ arc, title: "Mailer", objective: "Send mail", body })).id;
      const bodyOf = async () => ((await library.get(increment))?.fields as { body?: string }).body;

      const appended = await agent.call("edit_plan", { id: increment, append_body: added });
      assert.equal(appended.isError, false, appended.text);
      assert.equal(await bodyOf(), `${body}\n\n${added}`);

      for (const empty of ["", "  \n "]) {
        const refused = await agent.call("edit_plan", { id: increment, append_body: empty });
        assert.equal(refused.isError, true, `append_body ${JSON.stringify(empty)} was taken: ${refused.text}`);
      }
      assert.equal(await bodyOf(), `${body}\n\n${added}`, "nothing written");
    });
  });
});

test("9.56 · edit_plan's links names by id each of an increment's links it dropped and neither a kept nor an added one; an edit that drops none replies as an edit of another field does", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story: kept } = await planned(agent);
      const [first, second, added] = [
        (await library.addStory({ title: "Visitor can sign in" })).id,
        (await library.addStory({ title: "Visitor can sign out" })).id,
        (await library.addStory({ title: "Visitor can reset a password" })).id,
      ];
      const increment = (await library.addIncrement({ arc, title: "Mailer", objective: "Send mail", body: "Red then green", links: [first, kept, second] })).id;
      const linksOf = async () => ((await library.get(increment))?.fields as { links?: string[] }).links;

      const replaced = await agent.call("edit_plan", { id: increment, links: [kept, added] });
      assert.equal(replaced.isError, false, replaced.text);
      assert.deepEqual(await linksOf(), [kept, added]);
      assert.ok(replaced.text.includes(first) && replaced.text.includes(second), `both dropped links are named by id: ${replaced.text}`);
      assert.ok(!replaced.text.includes(kept) && !replaced.text.includes(added), `only the dropped links are named: ${replaced.text}`);

      const plain = await agent.call("edit_plan", { id: increment, objective: "Send every mail" });
      assert.equal(plain.isError, false, plain.text);
      assert.ok(![first, kept, second, added].some((link) => plain.text.includes(link)), `an edit without links names no link: ${plain.text}`);
      for (const links of [[added, kept], [added, kept, first]]) {
        const told = await agent.call("edit_plan", { id: increment, links });
        assert.equal(told.isError, false, told.text);
        assert.deepEqual(await linksOf(), links);
        assert.equal(told.text, plain.text, "an edit that drops none says nothing of dropped links");
      }
    });
  });
});
