import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { connect, type Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

import { BuiltCommand, dropTestProjects, inWorld, testServerUrl, uniqueProjectName, type Ran, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

async function inFactory(body: (world: World, built: Library) => Promise<void>): Promise<void> {
  await inWorld(command, async (world) => {
    const name = uniqueProjectName();
    const server = await connect({ url: testServerUrl() });
    try {
      await (await world.library()).markFactory();
      const built = await server.openProject(name);
      await built.recordFactory(world.project);
      await body(world, built);
    } finally {
      try {
        await server.close();
      } finally {
        await dropTestProjects([name]);
      }
    }
  });
}

async function arcAndIncrement(library: Library) {
  const arc = await workRecords(library).createArc({ title: "Launch the shop", intent: "Sell", endState: "Shoppers buy" });
  const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Cart lines", objective: "Grow the cart", body: "Red then green" });
  return { arc, increment };
}

const answered = (ran: Ran): string => (ran.code === 0 ? "written" : `refused: ${ran.stderr}${ran.stdout}`);

test("1.61 · `library edit <capability> --parent <id>` aimed at another project by --project, --arc or --increment reads the parent's code levels from that project's plan over the checkout's code, and still refuses a parent whose code has none, with nothing written", async () => {
  await inFactory(async (world, built) => {
    const story = await built.addStory({ title: "Shop" });
    const claims = await built.addCapability({ story: story.id, title: "1 · Claims" });
    const pricing = await built.addCapability({ story: story.id, title: "2 · Pricing" });
    const receipts = await built.addCapability({ story: story.id, title: "3 · Receipts" });
    const labels = await built.addCapability({ story: story.id, title: "4 · Labels" });
    const totals = await built.addCapability({ story: story.id, title: "5 · Totals" });
    const { arc, increment } = await arcAndIncrement(built);
    const src = path.join(world.folder, "packages/shop/src");
    mkdirSync(path.join(src, "cart"), { recursive: true });
    writeFileSync(path.join(world.folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
    writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
    writeFileSync(path.join(src, "price.ts"), "export const price = () => 2;\n");
    writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
    writeFileSync(path.join(src, "pricing.test.ts"), 'import { price } from "./price.js";\ntest("2.1 a price holds", () => price());\n');
    const parentOf = async (id: string) => ((await built.get(id))?.fields as { parent?: string } | undefined)?.parent;

    const nests: [string, string, string | undefined][] = [];
    for (const args of [
      ["library", "edit", receipts.id, "--parent", claims.id, "--project", built.name],
      ["library", "edit", labels.id, "--parent", claims.id, "--arc", arc.id],
      ["library", "edit", totals.id, "--parent", claims.id, "--increment", increment.id],
    ]) {
      const ran = await world.run(args);
      nests.push([args.at(-2)!, answered(ran), await parentOf(args[2]!)]);
    }
    assert.deepEqual(nests, [["--project", "written", claims.id], ["--arc", "written", claims.id], ["--increment", "written", claims.id]]);

    const history = await built.history({ id: receipts.id });
    const refused = await world.run(["library", "edit", receipts.id, "--parent", pricing.id, "--project", built.name]);
    const said = `${refused.stderr}${refused.stdout}`;
    assert.notEqual(refused.code, 0, said);
    assert.ok(said.includes(`${pricing.id} has no folder with its own entry file`), said);
    assert.equal(await parentOf(receipts.id), claims.id, "the capability still sits where it was");
    assert.deepEqual(await built.history({ id: receipts.id }), history, "nothing was written");
  });
});

async function shopWithTestsPastThePlan(world: World, built: Library) {
  const story = await built.addStory({ title: "Shop" });
  const cart = await built.addCapability({ story: story.id, title: "1 · Cart" });
  const pricing = await built.addCapability({ story: story.id, title: "2 · Pricing" });
  const receipts = await built.addCapability({ story: story.id, title: "3 · Receipts" });
  for (const [capability, title] of [[cart, "1.1 · Holds an item"], [pricing, "2.1 · Prices an item"], [receipts, "3.1 · Prints a line"]] as const) {
    await built.addContract({ capability: capability.id, title });
  }
  const src = path.join(world.folder, "packages/shop/src");
  mkdirSync(src, { recursive: true });
  writeFileSync(path.join(src, "cart.ts"), "export const cart = 1;\n");
  const tests = ["1.2", "1.3", "2.2", "2.7", "3.2", "3.12"].map((number) => `test("${number} a shop behaviour", () => cart);\n`).join("");
  writeFileSync(path.join(src, "cart.test.ts"), `import { cart } from "./cart.js";\n${tests}`);
  const titleOf = async (id: string) => ((await built.get(id))?.fields as { title?: string } | undefined)?.title;
  return { story, cart, pricing, receipts, titleOf, ...(await arcAndIncrement(built)) };
}

test("1.62 · `library new contract` aimed at another project by --project, --arc or --increment numbers the contract past the test numbers that project's story package carries in the checkout", async () => {
  await inFactory(async (world, built) => {
    const { cart, pricing, receipts, arc, increment } = await shopWithTestsPastThePlan(world, built);

    const added: [string, string, string | undefined][] = [];
    for (const args of [
      ["library", "new", "contract", "--capability", cart.id, "--title", "Added by project", "--project", built.name],
      ["library", "new", "contract", "--capability", pricing.id, "--title", "Added by arc", "--arc", arc.id],
      ["library", "new", "contract", "--capability", receipts.id, "--title", "Added by increment", "--increment", increment.id],
    ]) {
      const ran = await world.run(args);
      const written = (await built.list("contract")).find(({ fields }) => (fields as { title: string }).title.endsWith(args[6]!));
      added.push([args.at(-2)!, answered(ran), (written?.fields as { title?: string } | undefined)?.title]);
    }

    assert.deepEqual(added, [
      ["--project", "written", "1.4 · Added by project"],
      ["--arc", "written", "2.8 · Added by arc"],
      ["--increment", "written", "3.13 · Added by increment"],
    ]);
  });
});

test("1.62 · `library edit <contract> --capability <id>` aimed at another project by --project, --arc or --increment renumbers the moved contract past the test numbers that project's story package carries in the checkout", async () => {
  await inFactory(async (world, built) => {
    const { story, cart, pricing, receipts, arc, increment, titleOf } = await shopWithTestsPastThePlan(world, built);
    const drafts = await built.addCapability({ story: story.id, title: "4 · Drafts" });
    const first = await built.addContract({ capability: drafts.id, title: "4.1 · Totals its items" });
    const second = await built.addContract({ capability: drafts.id, title: "4.2 · Applies a discount" });
    const third = await built.addContract({ capability: drafts.id, title: "4.3 · Prints a total" });

    const moves: [string, string, string | undefined][] = [];
    for (const args of [
      ["library", "edit", first.id, "--capability", cart.id, "--project", built.name],
      ["library", "edit", second.id, "--capability", pricing.id, "--arc", arc.id],
      ["library", "edit", third.id, "--capability", receipts.id, "--increment", increment.id],
    ]) {
      const ran = await world.run(args);
      moves.push([args.at(-2)!, answered(ran), await titleOf(args[2]!)]);
    }

    assert.deepEqual(moves, [
      ["--project", "written", "1.4 · Totals its items"],
      ["--arc", "written", "2.8 · Applies a discount"],
      ["--increment", "written", "3.13 · Prints a total"],
    ]);
  });
});
