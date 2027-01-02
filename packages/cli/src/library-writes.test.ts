import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { connect, CONTRACT_DEFINITION } from "@storytree/library";
import { claim, openActivityLog } from "@storytree/session-management";
import { workRecords } from "@storytree/work-records";

import { BuiltCommand, dropTestProjects, inWorld, rerunOnConnectTimeout, storytree, testServerUrl, uniqueProjectName, type World } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

test("library 17.60 a list field given to `new` or `edit` as comma-separated ids is written as a list, from any shell", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const decisions = await Promise.all(["Mailer", "Hosting"].map((title) => library.recordDecision({ title, text: "Use the service", status: "proposed" })));
    const ids = decisions.map(({ id }) => id);

    const written = await world.run(["library", "new", "definition", "--term", "Stack", "--meaning", "What runs it", "--links", `${ids[0]}, ${ids[1]}`, "--project", world.project]);
    assert.equal(written.code, 0, written.stderr);
    const definition = (await library.list("definition")).find(({ id }) => written.stdout.includes(id));
    assert.deepEqual((definition?.fields as Record<string, unknown> | undefined)?.links, ids);

    const edited = await world.run(["library", "edit", definition!.id, "--links", ids[1]!, "--project", world.project]);
    assert.equal(edited.code, 0, edited.stderr);
    assert.deepEqual(((await library.get(definition!.id))?.fields as Record<string, unknown> | undefined)?.links, [ids[1]]);

    const before = (await library.changesSince(0)).cursor;
    const joined = await world.run(["library", "new", "definition", "--term", "Joined", "--meaning", "Shell-joined", "--links", ids.join(" "), "--project", world.project]);
    assert.notEqual(joined.code, 0, joined.stdout);
    assert.ok(joined.stderr.includes(`--links "id1,id2"`), joined.stderr);
    assert.deepEqual((await library.changesSince(before)).changes, []);

    const prose = await world.run(["library", "new", "definition", "--term", "Prose", "--meaning", "First, second", "--project", world.project]);
    assert.equal(prose.code, 0, prose.stderr);
    assert.equal(((await library.list("definition")).find(({ id }) => prose.stdout.includes(id))?.fields as Record<string, unknown> | undefined)?.meaning, "First, second");
  });
});

test("library 17.62 `new check` writes a quality control check enforcing a principle, and `read` returns it whole", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const rule = await library.writeKnowledge("principle", { title: "Test creation", description: "How tests are written", statement: "A test can disagree with the code", why: "Else it proves nothing", howToApply: "Work the expected value by hand" });
    const question = "Is any expected value computed the way the code computes it?";

    const written = await world.run(["library", "new", "check", "--title", "Tautological expected value", "--description", "Expected values worked by hand", "--question", question, "--howToAnswer", "Yes when the expected side repeats the formula", "--enforces", rule.id, "--project", world.project]);
    assert.equal(written.code, 0, written.stderr);
    const check = (await library.list("check")).find(({ id }) => written.stdout.includes(id));
    assert.deepEqual((check?.fields as Record<string, unknown> | undefined)?.enforces, [rule.id]);

    const read = await world.run(["library", "read", check!.id]);
    assert.equal(read.code, 0, read.stderr);
    assert.ok(read.stdout.includes(`[check]`) && read.stdout.includes(question), read.stdout);
  });
});

test("library 17.64 `new contract` numbers past the capability's contracts and the numbers its story package's tests carry, as plan_contract does", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "The shop" });
    const capability = await library.addCapability({ title: "1 · Cart", story: story.id });
    await library.addContract({ title: "1.1 · Holds an item", capability: capability.id });
    const src = path.join(world.folder, "packages/shop/src");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "cart.ts"), "export const cart = 1;\n");
    writeFileSync(path.join(src, "cart.test.ts"), 'import { cart } from "./cart.js";\ntest("1.2 an item is counted", () => cart);\ntest("1.3 a cart empties", () => cart);\n');

    const written = await world.run(["library", "new", "contract", "--capability", capability.id, "--title", "Totals its items", "--project", world.project]);
    assert.equal(written.code, 0, written.stderr);
    const contract = (await library.list("contract")).find(({ id }) => written.stdout.includes(id));
    assert.equal((contract?.fields as Record<string, unknown> | undefined)?.title, "1.4 · Totals its items");
  });
});

test("library 17.69 `new contract`'s answer counts the capability's other contracts that no numbered test carries yet and says to list them with `storytree map`, as plan_contract does", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "The shop" });
    const capability = await library.addCapability({ title: "1 · Cart", story: story.id });
    await library.addContract({ title: "1.1 · Holds an item", capability: capability.id });
    await library.addContract({ title: "1.2 · Refuses a sold-out item", capability: capability.id });
    const src = path.join(world.folder, "packages/shop/src");
    mkdirSync(src, { recursive: true });
    writeFileSync(path.join(src, "cart.ts"), "export const cart = 1;\n");
    writeFileSync(path.join(src, "cart.test.ts"), 'import { cart } from "./cart.js";\ntest("1.1 an item is held", () => cart);\n');

    const written = await world.run(["library", "new", "contract", "--capability", capability.id, "--title", "Totals its items", "--project", world.project]);
    assert.equal(written.code, 0, written.stderr);
    assert.match(written.stdout, new RegExp(`1 other contract of this capability has no test yet\\. If this one repeats it, retire it and build that one \\(list it with \`storytree map --select cap:${capability.id} --down 1 --kind contract --show\`\\)\\.`), written.stdout);
    assert.doesNotMatch(written.stdout, /Refuses a sold-out item/, "the untested contract is counted, not named");
    assert.doesNotMatch(written.stdout, /lane/, "a user's project has no lanes");

    const more = await world.run(["library", "new", "contract", "--capability", capability.id, "--title", "Empties the cart", "--project", world.project]);
    assert.equal(more.code, 0, more.stderr);
    assert.match(more.stdout, /2 other contracts of this capability have no test yet\. If this one repeats any of them, retire it and build that one \(list them with `storytree map/, more.stdout);
  });
});

test("library 17.65 `new contract` with a title past 300 characters is written, and its answer adds an advisory quoting the library's definition of a contract; a shorter title gets none", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "The shop" });
    const capability = await library.addCapability({ title: "1 · Cart", story: story.id });

    const long = await world.run(["library", "new", "contract", "--capability", capability.id, "--title", `Totals its items ${"and applies every discount ".repeat(12)}`, "--project", world.project]);
    assert.equal(long.code, 0, long.stderr);
    assert.match(long.stdout, /past 300 characters/);
    assert.ok(long.stdout.includes(CONTRACT_DEFINITION), long.stdout);
    assert.equal((await library.list("contract")).length, 1);

    const short = await world.run(["library", "new", "contract", "--capability", capability.id, "--title", "Empties", "--project", world.project]);
    assert.equal(short.code, 0, short.stderr);
    assert.ok(!short.stdout.includes(CONTRACT_DEFINITION), short.stdout);
  });
});

test("library 17.63 `library edit` and `retire`, run by a session holding an increment, hold a change to a story, capability, contract or link planned before it as a pending change on the increment, the live record left alone; `library read` of the increment, which the edit's next step names, lists each under its pending field as before and after, or its retirement (ADR-0966)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const promise = await library.addContract({ capability: form.id, title: "Accepts an address" });
    const link = await library.addCapability({ story: story.id, title: "Link" });
    const edge = await library.addEdge({ from: link.id, to: form.id });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Red then green" });
    const log = await openActivityLog(testServerUrl());
    try {
      const as = { CLAUDE_CODE_SESSION_ID: "caller" };
      assert.equal((await claim({ log, library, project: world.project, session: "caller", harness: "claude-code", branch: "claude/address-form" }, increment.id, "driving the address form")).ok, true);
      const live = await library.get(form.id);
      const edited = await world.run(["library", "edit", form.id, "--description", "Where they type it", "--project", world.project], as);
      assert.equal(edited.code, 0, edited.stderr);
      assert.match(edited.stdout, new RegExp(`pending on increment ${increment.id}`));
      assert.match(edited.stdout, new RegExp(`library read ${increment.id}`), "its next step names the increment that lists it");
      const retired = await world.run(["library", "retire", promise.id, "--reason", "overtaken", "--project", world.project], as);
      assert.equal(retired.code, 0, retired.stderr);
      assert.deepEqual(await library.get(form.id), live, "the live record is left alone");
      assert.notEqual(await library.get(promise.id), null, "the contract is still live");
      const unlinked = await world.run(["library", "retire", edge.id, "--reason", "read some other way", "--project", world.project], as);
      assert.equal(unlinked.code, 0, unlinked.stderr);
      assert.match(unlinked.stdout, new RegExp(`pending on increment ${increment.id}`), "an edge's retirement waits as a contract's does");
      assert.notEqual(await library.get(edge.id), null, "the edge is still live");

      const read = await world.run(["library", "read", increment.id]);
      assert.equal(read.code, 0, read.stderr);
      assert.match(read.stdout, /^pending: 3 changes/m, "listed under the field's own name, as every other field is");
      assert.match(read.stdout, new RegExp(`${form.id}.*\\n.*description: \\(none\\) -> Where they type it`));
      assert.match(read.stdout, new RegExp(`${promise.id}.*\\n.*retire: overtaken`));
      assert.match(read.stdout, new RegExp(`${edge.id}.*\\n.*retire: read some other way`));
    } finally {
      await log.close();
    }
  });
});

test("library 17.63 `library edit --project <another>`, run by a session holding an increment in that project's library on a branch, holds a change to a record planned before it as a pending change on that increment, the live record left alone, run from a folder whose project is not that one (ADR-0966, ADR-1348 D3)", async () => {
  await inWorld(command, async (world) => {
    const name = uniqueProjectName();
    const server = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      await (await world.library()).markFactory();
      const built = await server.openProject(name);
      await built.recordFactory(world.project);
      const arc = await workRecords(built).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
      const story = await built.addStory({ title: "Sign up" });
      const form = await built.addCapability({ story: story.id, title: "Form" });
      const increment = await workRecords(built).addIncrement({ arc: arc.id, title: "Address form", objective: "Rename it", body: "Red then green" });
      assert.equal((await claim({ log, library: built, project: built.name, session: "caller", harness: "claude-code", branch: "claude/address-form" }, increment.id, "driving the address form")).ok, true);
      const live = await built.get(form.id);

      const edited = await world.run(["library", "edit", form.id, "--description", "Where they type it", "--project", built.name], { CLAUDE_CODE_SESSION_ID: "caller" });

      assert.equal(edited.code, 0, edited.stderr);
      assert.match(edited.stdout, new RegExp(`pending on increment ${increment.id}`), edited.stdout);
      assert.deepEqual(await built.get(form.id), live, "the live record is left alone");
      const pending = ((await built.get(increment.id))?.fields as { pending?: { record: string; after?: unknown }[] }).pending;
      assert.deepEqual(pending?.map(({ record, after }) => [record, after]), [[form.id, { description: "Where they type it" }]]);
    } finally {
      try {
        await log.close();
        await server.close();
      } finally {
        await dropTestProjects([name]);
      }
    }
  });
});

test("library 17.63 `library edit … --increment <increment>`, run by a session holding that increment on a branch, takes the increment as where the write goes, not as a record field, and holds a change to a contract planned before it as a pending change on that increment, the live contract left alone (ADR-0966, ADR-1348 D3)", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors sign up" });
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const other = await library.addCapability({ story: story.id, title: "Checks" });
    const promise = await library.addContract({ capability: form.id, title: "Accepts an address" });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Address form", objective: "Move it", body: "Red then green" });
    const log = await openActivityLog(testServerUrl());
    try {
      assert.equal((await claim({ log, library, project: world.project, session: "caller", harness: "claude-code", branch: "claude/address-form" }, increment.id, "driving the address form")).ok, true);
      const live = await library.get(promise.id);

      const edited = await world.run(["library", "edit", promise.id, "--capability", other.id, "--increment", increment.id], { CLAUDE_CODE_SESSION_ID: "caller" });

      assert.equal(edited.code, 0, edited.stderr);
      assert.match(edited.stdout, new RegExp(`pending on increment ${increment.id}`), edited.stdout);
      assert.deepEqual(await library.get(promise.id), live, "the live contract is left alone");
      const pending = ((await library.get(increment.id))?.fields as { pending?: { record: string; after?: unknown }[] }).pending;
      assert.deepEqual(pending?.map(({ record, after }) => [record, after]), [[promise.id, { capability: other.id, title: "2.1 · Accepts an address" }]]);
    } finally {
      await log.close();
    }
  });
});

async function shopWithCart(world: World) {
  const library = await world.library();
  const story = await library.addStory({ title: "Shop" });
  const claims = await library.addCapability({ story: story.id, title: "Claims" });
  const pricing = await library.addCapability({ story: story.id, title: "Pricing" });
  const receipts = await library.addCapability({ story: story.id, title: "Receipts" });
  const src = path.join(world.folder, "packages/shop/src");
  mkdirSync(path.join(src, "cart"), { recursive: true });
  writeFileSync(path.join(world.folder, "packages/shop/package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
  writeFileSync(path.join(src, "cart/index.ts"), "export const add = () => 1;\n");
  writeFileSync(path.join(src, "price.ts"), "export const price = () => 2;\n");
  writeFileSync(path.join(src, "claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
  writeFileSync(path.join(src, "pricing.test.ts"), 'import { price } from "./price.js";\ntest("2.1 a price holds", () => price());\n');
  const parentOf = async (id: string) => ((await library.get(id))?.fields as { parent?: string } | undefined)?.parent;
  return { library, story, claims, pricing, receipts, parentOf };
}

test("library 17.71 `library edit <capability> --parent <id>` nests it under a parent whose code, read from the project's code survey, has a folder with its own entry file, and refuses one whose code has none, naming the parent and the rule, with nothing written", async () => {
  await inWorld(command, async (world) => {
    const { library, claims, pricing, receipts, parentOf } = await shopWithCart(world);

    const moved = await world.run(["library", "edit", receipts.id, "--parent", claims.id, "--project", world.project]);
    assert.equal(moved.code, 0, `${moved.stderr}${moved.stdout}`);
    assert.equal(await parentOf(receipts.id), claims.id, "nested under a parent whose code has src/cart with its own index.ts");

    const history = await library.history({ id: receipts.id });
    const refused = await world.run(["library", "edit", receipts.id, "--parent", pricing.id, "--project", world.project]);
    const said = `${refused.stderr}${refused.stdout}`;
    assert.notEqual(refused.code, 0, said);
    assert.ok(said.includes(pricing.id), `the refusal names the parent: ${said}`);
    assert.match(said, /entry file/, "and the rule: a folder with its own entry file");
    assert.match(said, /nested package/, "or a nested package");
    assert.equal(await parentOf(receipts.id), claims.id, "the capability still sits where it was");
    assert.deepEqual(await library.history({ id: receipts.id }), history, "nothing was written");
  });
});

test("library 17.71 · `library edit <capability> --parent <id>` and `--parent none`, run by a session holding an increment on a branch, each wait pending on that increment with the live plan unchanged, alone or beside --title, and the answer says so; with --live the nest and the clear go to the live plan", async (t) => {
  await inWorld(command, async (world) => {
    const { library, story, claims, pricing, receipts, parentOf } = await shopWithCart(world);
    const labels = await library.addCapability({ story: story.id, title: "Labels" });
    const arc = await workRecords(library).createArc({ title: "Launch the shop", intent: "Sell", endState: "Shoppers buy" });
    const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Cart lines", objective: "Nest receipts", body: "Red then green" });
    const log = await openActivityLog(testServerUrl());
    try {
      const as = { CLAUDE_CODE_SESSION_ID: "caller" };
      const run = (what: string, args: readonly string[]) => rerunOnConnectTimeout(t, what, () => world.run(args, as));
      assert.equal((await claim({ log, library, project: world.project, session: "caller", harness: "claude-code", branch: "claude/cart-lines" }, increment.id, "driving the cart lines")).ok, true);
      const nested = await run("a live nest", ["library", "edit", labels.id, "--parent", claims.id, "--live", "--project", world.project]);
      assert.equal(nested.code, 0, `${nested.stderr}${nested.stdout}`);
      assert.equal(await parentOf(labels.id), claims.id, "with --live the nest goes to the live plan");

      const before = [await library.get(receipts.id), await library.get(pricing.id), await library.get(labels.id)];
      const answers: [string, number | null, boolean][] = [];
      for (const [what, args] of [
        ["a parent alone", [receipts.id, "--parent", claims.id]],
        ["a parent beside a title", [pricing.id, "--title", "Prices", "--parent", claims.id, "--increment", increment.id]],
        ["a cleared parent", [labels.id, "--parent", "none"]],
      ] as const) {
        const answer = await run(what, ["library", "edit", ...args, "--project", world.project]);
        answers.push([what, answer.code, new RegExp(`pending on increment ${increment.id}`).test(answer.stdout)]);
      }
      assert.deepEqual(answers, [["a parent alone", 0, true], ["a parent beside a title", 0, true], ["a cleared parent", 0, true]]);
      assert.deepEqual([await library.get(receipts.id), await library.get(pricing.id), await library.get(labels.id)], before, "the live plan is unchanged");
      const pending = ((await library.get(increment.id))?.fields as { pending?: { record: string; after?: Record<string, unknown> }[] }).pending ?? [];
      assert.deepEqual(pending.map(({ record, after }) => [record, after]), [
        [receipts.id, { parent: claims.id }],
        [pricing.id, { title: "Prices", parent: claims.id }],
        [labels.id, { parent: null }],
      ]);
      const cleared = await run("a live clear", ["library", "edit", labels.id, "--parent", "none", "--live", "--project", world.project]);
      assert.equal(cleared.code, 0, `${cleared.stderr}${cleared.stdout}`);
      assert.equal(await parentOf(labels.id), undefined, "with --live the clear makes it a top capability again");
    } finally {
      await log.close();
    }
  });
});

test("library 17.71 · `library edit <capability> --parent <id>` run in a git worktree reads that worktree's branch: a parent whose folder with its own entry file is committed on the branch, not on main, takes the nest there, though main refuses it", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Shop" });
    const claims = await library.addCapability({ story: story.id, title: "Claims" });
    const receipts = await library.addCapability({ story: story.id, title: "Receipts" });
    const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, stdio: "pipe" });
    const shop = (root: string) => path.join(root, "packages/shop");
    mkdirSync(path.join(shop(world.folder), "src"), { recursive: true });
    writeFileSync(path.join(shop(world.folder), "package.json"), JSON.stringify({ name: "@x/shop", type: "module" }));
    writeFileSync(path.join(shop(world.folder), "src/claim.ts"), "export const add = () => 1;\n");
    writeFileSync(path.join(shop(world.folder), "src/claims.test.ts"), 'import { add } from "./claim.js";\ntest("1.1 a claim holds", () => add());\n');
    git(world.folder, "init");
    git(world.folder, "add", ".");
    git(world.folder, "commit", "-m", "Shop with flat claims");
    const branch = path.join(path.dirname(world.folder), "lane");
    git(world.folder, "worktree", "add", "-b", "claude/cart", branch);
    mkdirSync(path.join(shop(branch), "src/cart"), { recursive: true });
    writeFileSync(path.join(shop(branch), "src/cart/index.ts"), "export const add = () => 1;\n");
    writeFileSync(path.join(shop(branch), "src/claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("1.1 a claim holds", () => add());\n');
    git(branch, "add", ".");
    git(branch, "commit", "-m", "Claims gets src/cart with its own index.ts");
    const parentOf = async (id: string) => ((await library.get(id))?.fields as { parent?: string } | undefined)?.parent;
    const args = ["library", "edit", receipts.id, "--parent", claims.id, "--project", world.project];

    const onMain = await world.run(args);
    assert.notEqual(onMain.code, 0, `${onMain.stderr}${onMain.stdout}`);
    assert.match(`${onMain.stderr}${onMain.stdout}`, /has no folder with its own entry file/, "main's claims code is one flat file");
    assert.equal(await parentOf(receipts.id), undefined);

    const onBranch = await storytree(command.script, args, { cwd: branch, home: world.home });
    assert.equal(onBranch.code, 0, `${onBranch.stderr}${onBranch.stdout}`);
    assert.equal(await parentOf(receipts.id), claims.id, "nested under claims, whose src/cart/index.ts the worktree's branch adds");
  });
});

async function reCutShop(world: World) {
  const shop = await shopWithCart(world);
  const { library, claims } = shop;
  writeFileSync(path.join(world.folder, "packages/shop/src/claims.test.ts"), 'import { add } from "./cart/index.js";\ntest("5.1 a claim holds", () => add());\n');
  const promise = await library.addContract({ capability: claims.id, title: "A claim holds" });
  const arc = await workRecords(library).createArc({ title: "Launch the shop", intent: "Sell", endState: "Shoppers buy" });
  const increment = await workRecords(library).addIncrement({ arc: arc.id, title: "Re-cut claims", objective: "Renumber claims and nest receipts", body: "Red then green" });
  const pendingOn = async (id: string) => (((await library.get(id))?.fields as { pending?: { record: string; after?: Record<string, unknown> }[] }).pending ?? []).map(({ record, after }) => [record, after]);
  return { ...shop, promise, arc, increment, pendingOn };
}

test("library 17.76 · library edit <capability> --parent <id>, under a claimed increment whose pending retitle gives the parent the number its tests carry, waits on that increment with the live plan unchanged; with --live, or from a session holding no increment, it is refused for want of a level and nothing is written", async () => {
  await inWorld(command, async (world) => {
    const { library, claims, receipts, promise, increment, pendingOn } = await reCutShop(world);
    const log = await openActivityLog(testServerUrl());
    try {
      const as = { CLAUDE_CODE_SESSION_ID: "caller" };
      assert.equal((await claim({ log, library, project: world.project, session: "caller", harness: "claude-code", branch: "claude/re-cut" }, increment.id, "re-cutting claims")).ok, true);
      for (const args of [[claims.id, "--title", "5 · Claims"], [promise.id, "--title", "5.1 · A claim holds"]]) {
        const retitled = await world.run(["library", "edit", ...args, "--project", world.project], as);
        assert.equal(retitled.code, 0, `${retitled.stderr}${retitled.stdout}`);
      }
      const retitles = [[claims.id, { title: "5 · Claims" }], [promise.id, { title: "5.1 · A claim holds" }]];
      assert.deepEqual(await pendingOn(increment.id), retitles, "the re-cut waits on the increment");
      const before = [await library.get(receipts.id), await library.get(claims.id), await library.get(promise.id)];
      const history = await library.history({ id: receipts.id });
      const nest = ["library", "edit", receipts.id, "--parent", claims.id, "--project", world.project];

      for (const [what, args, env] of [
        ["with --live", [...nest, "--live"], as],
        ["from a session holding no increment", nest, { CLAUDE_CODE_SESSION_ID: "bystander" }],
      ] as const) {
        const refused = await world.run([...args], env);
        const said = `${refused.stderr}${refused.stdout}`;
        assert.notEqual(refused.code, 0, `${what}: ${said}`);
        assert.ok(said.includes(`${claims.id} has no folder with its own entry file`), `${what}, judged by the live plan: ${said}`);
      }
      assert.deepEqual(await library.history({ id: receipts.id }), history, "nothing was written");
      assert.deepEqual(await pendingOn(increment.id), retitles, "nor pended");

      const nested = await world.run(nest, as);
      assert.equal(nested.code, 0, `${nested.stderr}${nested.stdout}`);
      assert.match(nested.stdout, new RegExp(`pending on increment ${increment.id}`), nested.stdout);
      assert.deepEqual(await pendingOn(increment.id), [...retitles, [receipts.id, { parent: claims.id }]]);
      assert.deepEqual([await library.get(receipts.id), await library.get(claims.id), await library.get(promise.id)], before, "the live plan is unchanged");
    } finally {
      await log.close();
    }
  });
});

test("library 17.76 · library edit <capability> --parent <id>, under a claimed increment on which the capability's move to the parent's story is pending, waits on that increment with the live plan unchanged", async () => {
  await inWorld(command, async (world) => {
    const { library, receipts, increment, pendingOn } = await reCutShop(world);
    const billing = await library.addStory({ title: "Billing" });
    const invoices = await library.addCapability({ story: billing.id, title: "Invoices" });
    const totals = await library.addCapability({ story: billing.id, title: "7 · Totals" });
    const src = path.join(world.folder, "packages/billing/src");
    mkdirSync(path.join(src, "invoice"), { recursive: true });
    writeFileSync(path.join(world.folder, "packages/billing/package.json"), JSON.stringify({ name: "@x/billing", type: "module" }));
    writeFileSync(path.join(src, "invoice/index.ts"), "export const draw = () => 3;\n");
    writeFileSync(path.join(src, "invoices.test.ts"), 'import { draw } from "./invoice/index.js";\ntest("1.1 an invoice is drawn", () => draw());\n');
    const live = await world.run(["library", "edit", totals.id, "--parent", invoices.id, "--project", world.project]);
    assert.equal(live.code, 0, `the parent's level is in the live code: ${live.stderr}${live.stdout}`);
    const log = await openActivityLog(testServerUrl());
    try {
      const as = { CLAUDE_CODE_SESSION_ID: "caller" };
      assert.equal((await claim({ log, library, project: world.project, session: "caller", harness: "claude-code", branch: "claude/re-cut" }, increment.id, "moving receipts to billing")).ok, true);
      const moved = await world.run(["library", "edit", receipts.id, "--story", billing.id, "--project", world.project], as);
      assert.equal(moved.code, 0, `${moved.stderr}${moved.stdout}`);
      assert.deepEqual(await pendingOn(increment.id), [[receipts.id, { story: billing.id }]], "the move waits on the increment");
      const before = await library.get(receipts.id);

      const nested = await world.run(["library", "edit", receipts.id, "--parent", invoices.id, "--project", world.project], as);

      assert.equal(nested.code, 0, `${nested.stderr}${nested.stdout}`);
      assert.match(nested.stdout, new RegExp(`pending on increment ${increment.id}`), nested.stdout);
      assert.deepEqual(await pendingOn(increment.id), [[receipts.id, { story: billing.id, parent: invoices.id }]]);
      assert.deepEqual(await library.get(receipts.id), before, "the live plan is unchanged");
    } finally {
      await log.close();
    }
  });
});

test("library 17.76 · library edit <capability> --parent <id> --increment <increment>, from a session holding two increments, reads the parent's code levels with the named increment's pending changes laid over and waits on it, though the same edit naming none is refused", async () => {
  await inWorld(command, async (world) => {
    const { library, claims, receipts, arc, increment, pendingOn } = await reCutShop(world);
    const other = await workRecords(library).addIncrement({ arc: arc.id, title: "Price list", objective: "Price the shop", body: "Red then green" });
    const log = await openActivityLog(testServerUrl());
    try {
      const as = { CLAUDE_CODE_SESSION_ID: "caller" };
      for (const [held, branch] of [[increment, "claude/re-cut"], [other, "claude/price-list"]] as const) {
        assert.equal((await claim({ log, library, project: world.project, session: "caller", harness: "claude-code", branch }, held.id, "driving both")).ok, true);
      }
      const retitled = await world.run(["library", "edit", claims.id, "--title", "5 · Claims", "--increment", increment.id, "--project", world.project], as);
      assert.equal(retitled.code, 0, `${retitled.stderr}${retitled.stdout}`);
      const retitles = [[claims.id, { title: "5 · Claims" }]];
      assert.deepEqual(await pendingOn(increment.id), retitles, "the re-cut waits on the increment named");
      const before = await library.get(receipts.id);
      const nest = ["library", "edit", receipts.id, "--parent", claims.id, "--project", world.project];

      const unnamed = await world.run(nest, as);
      assert.notEqual(unnamed.code, 0, `${unnamed.stderr}${unnamed.stdout}`);
      assert.ok(`${unnamed.stderr}${unnamed.stdout}`.includes(`${claims.id} has no folder with its own entry file`), `it would wait on the increment claimed last, which holds no re-cut: ${unnamed.stderr}${unnamed.stdout}`);

      const named = await world.run([...nest, "--increment", increment.id], as);

      assert.equal(named.code, 0, `${named.stderr}${named.stdout}`);
      assert.match(named.stdout, new RegExp(`pending on increment ${increment.id}`), named.stdout);
      assert.deepEqual(await pendingOn(increment.id), [...retitles, [receipts.id, { parent: claims.id }]]);
      assert.deepEqual(await pendingOn(other.id), [], "nothing waits on the other increment");
      assert.deepEqual(await library.get(receipts.id), before, "the live plan is unchanged");
    } finally {
      await log.close();
    }
  });
});

test("library 17.74 · `library edit --help` names `--frontCoverOf <story|capability>` as how an existing decision becomes that story's or capability's founding decision, and says that frontCoverOf is a list the edit replaces whole, so the shelves to keep are named too", async () => {
  await inWorld(command, async (world) => {
    const help = await world.run(["library", "edit", "--help"]);

    assert.equal(help.code, 0, help.stderr);
    const naming = help.stdout.split("\n").filter((line) => line.includes("--frontCoverOf <story|capability>"));
    assert.ok(naming.some((line) => /existing decision/.test(line) && /founding decision/.test(line)), `no line names --frontCoverOf <story|capability> as how an existing decision becomes a founding decision: ${help.stdout}`);
    const said = naming.join("\n");
    assert.match(said, /\blist\b/i, said);
    assert.match(said, /\breplaces\b[^.;]*\bwhole\b/i, said);
    assert.match(said, /\bkeep\b/i, said);
  });
});

test("library 17.75 · `library edit <decision> --links <capability>` is refused naming `library edit <decision> --frontCoverOf <story|capability>` as how an existing decision becomes its founding decision, and says that frontCoverOf is a list the edit replaces whole, so the shelves to keep are named too, and the decision is unchanged", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Sign up" });
    const form = await library.addCapability({ story: story.id, title: "Form" });
    const decision = await library.recordDecision({ title: "Mailer", text: "Use the service", status: "accepted" });
    const before = await library.get(decision.id);
    const history = await library.history({ id: decision.id });

    const refused = await world.run(["library", "edit", decision.id, "--links", form.id, "--project", world.project]);

    const said = `${refused.stderr}${refused.stdout}`;
    assert.notEqual(refused.code, 0, said);
    assert.match(said, new RegExp(`library edit (<decision>|${decision.id}) --frontCoverOf (<story\\|capability>|${form.id})`), said);
    assert.match(said, /founding decision|front cover/i, said);
    assert.match(said, /\blist\b/i, said);
    assert.match(said, /\breplaces\b[^.;]*\bwhole\b/i, said);
    assert.match(said, /\bkeep\b/i, said);
    assert.deepEqual(await library.get(decision.id), before, "the decision is unchanged");
    assert.deepEqual(await library.history({ id: decision.id }), history, "nothing was written to it");
  });
});
