import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { contractHealth } from "@storytree/contract-health";
import { waitUntil } from "@storytree/test-waits";
import { readClaims } from "@storytree/session-management";
import { withTestClient } from "@storytree/library/testing/pg";
import { claudeCode, codex, idOf, withAgent } from "../testing/agent.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, placeTestServer } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { FOUNDED, planned, withProject } from "../testing/tool-world.js";

test("9.12 on an imported story storytree draws, plan_capability is refused, naming the capability holding the files given to name and describe, plan_edge is refused, and edit_plan changes a capability's title and description, never its covers or links", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "src", "cart"), { recursive: true });
    mkdirSync(path.join(shop, "src", "pay"));
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop", type: "module" }));
    writeFileSync(path.join(shop, "src", "cart", "index.js"), "import { pay } from \"../pay/index.js\";\nexport const cart = () => pay(1);\n");
    writeFileSync(path.join(shop, "src", "pay", "index.js"), "export const pay = (n) => n;\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const imported = await agent.call("import_project", { folder: "../shop" });
      assert.equal(imported.isError, false, imported.text);
      const story = (await library.list("story")).find((one) => one.fields.mapped !== undefined)!;
      const drawn = (await library.list("capability")).filter((one) => one.fields.story === story.id);
      const cart = drawn.find((one) => one.fields.covers?.some((cover) => cover.endsWith("src/cart")))!;
      const pay = drawn.find((one) => one.fields.covers?.some((cover) => cover.endsWith("src/pay")))!;
      assert.ok(cart !== undefined && pay !== undefined, JSON.stringify(drawn.map((one) => one.fields.covers)));

      const refused = await agent.call("plan_capability", { story: story.id, title: "Checkout", covers: ["src/cart/index.js"], ...FOUNDED });
      assert.equal(refused.isError, true, refused.text);
      assert.match(refused.text, /draws .* capabilities from its code's imports/);
      assert.ok(refused.text.includes(cart.id), refused.text);
      assert.match(refused.text, /name and describe it with edit_plan/);
      assert.equal((await library.list("capability")).filter((one) => one.fields.story === story.id).length, drawn.length, "nothing is planned");
      const both = await agent.call("plan_capability", { story: story.id, title: "Shop", covers: ["src"], ...FOUNDED });
      assert.equal(both.isError, true, both.text);
      assert.ok(both.text.includes(cart.id) && both.text.includes(pay.id), both.text);
      assert.match(both.text, /name and describe them with edit_plan/);
      const none = await agent.call("plan_capability", { story: story.id, title: "Shipping", covers: ["src/ship"], ...FOUNDED });
      assert.equal(none.isError, true, none.text);
      assert.match(none.text, /a file no capability holds yet is drawn when you import the folder again/);

      const linked = await agent.call("plan_edge", { from: pay.id, to: cart.id });
      assert.equal(linked.isError, true, linked.text);
      assert.match(linked.text, /links from its code's imports/);
      for (const change of [{ covers: ["src/cart", "src/pay"] }, { depends_on: [] }]) {
        const redrawn = await agent.call("edit_plan", { id: cart.id, live: true, ...change });
        assert.equal(redrawn.isError, true, redrawn.text);
        assert.match(redrawn.text, /only a capability's title and description/);
      }
      assert.deepEqual((await library.get(cart.id))?.fields["covers" as never], cart.fields.covers);

      const named = await agent.call("edit_plan", { id: cart.id, title: "Cart", description: "Holds what the buyer picked", live: true });
      assert.notEqual(named.isError, true, named.text);
      assert.match(String((await library.get(cart.id))?.fields["title" as never]), /Cart$/);
    });
  });
});

test("9.41 edit_plan sets a drawn capability's store links, the tables the mapping agent judged its code sends statements to, replacing them, says they are drawn as judged, and refuses a link with no cite with nothing written", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "src", "cart"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop", type: "module" }));
    writeFileSync(path.join(shop, "src", "cart", "index.js"), "export const cart = () => 1;\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      assert.equal((await agent.call("import_project", { folder: "../shop" })).isError, false);
      const story = (await library.list("story")).find((one) => one.fields.mapped !== undefined)!;
      const cart = (await library.list("capability")).find((one) => one.fields.story === story.id)!;
      const orders = { store: "postgres://db/shop", table: "orders", direction: "both", cites: ["src/cart/index.js:1"] };

      const linked = await agent.call("edit_plan", { id: cart.id, live: true, store_links: [orders, { ...orders, table: "people", direction: "read" }] });
      assert.notEqual(linked.isError, true, linked.text);
      assert.match(linked.text, /2 store links, drawn as judged/);
      assert.deepEqual((await library.get(cart.id))?.fields["storeLinks" as never], [orders, { ...orders, table: "people", direction: "read" }]);

      const uncited = await agent.call("edit_plan", { id: cart.id, live: true, store_links: [{ ...orders, cites: ["src/cart/index.js"] }] });
      assert.equal(uncited.isError, true, uncited.text);
      assert.equal(((await library.get(cart.id))?.fields as { storeLinks?: unknown[] } | undefined)?.storeLinks?.length, 2, "nothing was written");

      await agent.call("edit_plan", { id: cart.id, live: true, store_links: [orders] });
      assert.deepEqual((await library.get(cart.id))?.fields["storeLinks" as never], [orders], "a correction replaces them");
    });
  });
});

test("9.12 plan_capability on an imported story whose code storytree cannot read records what the agent mapped with the folders and files it covers, refusing none or an overlap by naming the capability to correct, which edit_plan corrects", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { added: [app] } = await library.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
      const stats = idOf(await agent.call("plan_capability", { story: app!.id, title: "Stats page", covers: ["app/(app)/stats", "components/stats", "lib/stats.ts"], ...FOUNDED }));
      assert.deepEqual(((await library.get(stats))?.fields as { covers?: string[] } | undefined)?.covers, ["app/(app)/stats", "components/stats", "lib/stats.ts"]);

      const none = await agent.call("plan_capability", { story: app!.id, title: "Charts", ...FOUNDED });
      assert.equal(none.isError, true);
      assert.match(none.text, /covers/);
      const overlap = await agent.call("plan_capability", { story: app!.id, title: "Charts", covers: ["components/stats/chart.tsx"], ...FOUNDED });
      assert.equal(overlap.isError, true);
      assert.match(overlap.text, new RegExp(`${stats}.*edit|edit.*${stats}|correct that capability`), overlap.text);
      assert.ok(overlap.text.includes(stats), overlap.text);

      const corrected = await agent.call("edit_plan", { id: stats, covers: ["app/(app)/stats", "components/stats", "lib/stats.ts", "lib/stats-format.ts"] });
      assert.notEqual(corrected.isError, true, corrected.text);
      assert.deepEqual(((await library.get(stats))?.fields as { covers?: string[] } | undefined)?.covers, ["app/(app)/stats", "components/stats", "lib/stats.ts", "lib/stats-format.ts"]);
    });
  });
});

test("9.26 plan_contract and edit_plan take proved_by, the existing tests that prove the contract, and record it as the contract's provedBy", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { added: [app] } = await library.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
      const api = idOf(await agent.call("plan_capability", { story: app!.id, title: "Api", covers: ["api"], ...FOUNDED }));
      const sums = idOf(await agent.call("plan_contract", { capability: api, title: "Sums the cart", proved_by: ["tests/test_api.py::test_sums"] }));
      const provedBy = async () => ((await library.get(sums))?.fields as { provedBy?: string[] } | undefined)?.provedBy;
      assert.deepEqual(await provedBy(), ["tests/test_api.py::test_sums"]);
      const corrected = await agent.call("edit_plan", { id: sums, proved_by: ["tests/test_api.py::TestSums"] });
      assert.notEqual(corrected.isError, true, corrected.text);
      assert.deepEqual(await provedBy(), ["tests/test_api.py::TestSums"]);
    });
  });
});

test("9.42 · plan_contract and edit_plan take observability as proof with its freshness and watcher, and show_plan says it in full: proved by observability as proof, its reading within its freshness, recorded by its watcher", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Agent activity log", ...FOUNDED }));
      const log = idOf(await agent.call("plan_capability", { story, title: "Shared log", ...FOUNDED }));
      const observed = { by: "observability-as-proof", reason: "Only the laptop and the box doing real work show it.", freshness: "2d", watcher: "the Mint box's activity watcher" };
      const both = idOf(await agent.call("plan_contract", { capability: log, title: "Two machines' lines read back in order", proof: observed }));
      assert.deepEqual(((await library.get(both))?.fields as { proof?: unknown } | undefined)?.proof, observed);
      const later = idOf(await agent.call("plan_contract", { capability: log, title: "Lines arrive within a minute" }));
      const corrected = await agent.call("edit_plan", { id: later, proof: { ...observed, freshness: "36h" } });
      assert.notEqual(corrected.isError, true, corrected.text);
      const refused = await agent.call("edit_plan", { id: later, proof: { by: "observability-as-proof", reason: "Seen live." } });
      assert.equal(refused.isError, true, "observability as proof without its freshness and watcher is refused");

      const plan = (await agent.call("show_plan")).text;
      const line = (id: string) => plan.split("\n").find((one) => one.includes(`(${id})`)) ?? "";
      assert.match(line(both), /; proved by observability as proof, a live reading no older than 2 days recorded by the Mint box's activity watcher: Only the laptop and the box doing real work show it\.$/, plan);
      assert.match(line(later), /; proved by observability as proof, a live reading no older than 36 hours recorded by /, plan);
      await agent.call("edit_plan", { id: later, proof: { ...observed, freshness: "1d" } });
      const again = (await agent.call("show_plan")).text;
      assert.match(again.split("\n").find((one) => one.includes(`(${later})`)) ?? "", /no older than 1 day recorded by /, "one day, in the singular");
      await agent.call("edit_plan", { id: later, proof: { ...observed, freshness: "1h" } });
      assert.match((await agent.call("show_plan")).text.split("\n").find((one) => one.includes(`(${later})`)) ?? "", /no older than 1 hour recorded by /, "one hour, in the singular");
    });
  });
});

test("9.33 plan_contract and edit_plan take proof, how the contract is proved with its reason, and show_plan says it on each contract's line, a capability's or an edge's, in full words, or that none is chosen yet", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Buyer checks out", ...FOUNDED }));
      const totals = idOf(await agent.call("plan_capability", { story, title: "Totals", ...FOUNDED }));
      const sums = idOf(await agent.call("plan_contract", { capability: totals, title: "Sums the cart", proof: { by: "test-criterion", reason: "The total is a returned value a test reads." } }));
      const shown = idOf(await agent.call("plan_contract", { capability: totals, title: "Shows the total where the buyer looks" }));
      const rounds = idOf(await agent.call("plan_contract", { capability: totals, title: "Rounds to the cent" }));
      const tax = idOf(await agent.call("plan_capability", { story, title: "Tax", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: totals, to: tax }));
      const taxed = idOf(await agent.call("plan_contract", { edge, title: "Totals include the tax", proof: { by: "test-criterion", reason: "The taxed total is a returned value." } }));
      const corrected = await agent.call("edit_plan", { id: shown, proof: { by: "agentic-user-acceptance-testing", reason: "Whether a buyer can find the total is judged on screen." } });
      assert.notEqual(corrected.isError, true, corrected.text);
      assert.deepEqual(((await library.get(shown))?.fields as { proof?: unknown } | undefined)?.proof, { by: "agentic-user-acceptance-testing", reason: "Whether a buyer can find the total is judged on screen." });

      const plan = (await agent.call("show_plan")).text;
      const line = (id: string) => plan.split("\n").find((one) => one.includes(`(${id})`)) ?? "";
      assert.match(line(sums), /; proved by a test criterion: The total is a returned value a test reads\.$/, plan);
      assert.match(line(shown), /; proved by agentic user acceptance testing: Whether a buyer can find the total is judged on screen\.$/, plan);
      assert.match(line(rounds), /; how it is proved is not chosen yet$/, plan);
      assert.match(line(taxed), /: proved by a test criterion: The taxed total is a returned value\.$/, plan);
    });
  });
});

test("9.29 plan_edge, called by a session holding no increment on a branch, writes an edge between two capabilities of one story, plan_contract given an edge writes that edge's contract, edit_plan corrects an edge's description, and show_plan lists each story's edges with their contracts", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED }));
      const form = idOf(await agent.call("plan_capability", { story, title: "Email form", ...FOUNDED }));
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: form, description: "Reads the form" }));
      const contract = idOf(await agent.call("plan_contract", { edge, title: "The link reads the form's checked address" }));
      const corrected = await agent.call("edit_plan", { id: edge, description: "Reads the form's address" });
      assert.notEqual(corrected.isError, true, corrected.text);

      const node = (await library.projectTree()).stories.find(({ id }) => id === story)!;
      assert.deepEqual(node.edges, [{ id: edge, from: link, to: form, description: "Reads the form's address", contracts: [{ id: contract, title: "2.1 · The link reads the form's checked address", health: { reported: { state: "not-checked" }, verified: { state: "not-checked" } } }] }]);
      assert.deepEqual(node.capabilities.find(({ id }) => id === link)?.dependsOn, [form], "the capability's dependsOn reads the edge");
      assert.deepEqual(node.capabilities.map(({ contracts }) => contracts), [[], []], "neither capability holds the edge's contract");

      const plan = await agent.call("show_plan");
      assert.match(plan.text, new RegExp(`Edge \\(${edge}\\): "2 · Confirmation link" depends on "1 · Email form": Reads the form's address\n    Contract "2\\.1 · The link reads the form's checked address" \\(${contract}\\)`), plan.text);
      const other = idOf(await agent.call("plan_story", { title: "Mail", ...FOUNDED }));
      const sender = idOf(await agent.call("plan_capability", { story: other, title: "Sender", ...FOUNDED }));
      const across = await agent.call("plan_edge", { from: link, to: sender });
      assert.equal(across.isError, true, "a link between stories is no edge");
      assert.match(across.text, /another story's capability: a link between stories is a dependsOn/, across.text);
      for (const owners of [{ capability: form, edge }, {}]) {
        const refused = await agent.call("plan_contract", { ...owners, title: "Belongs nowhere, or twice" });
        assert.equal(refused.isError, true, JSON.stringify(owners));
        assert.match(refused.text, /Give the capability the contract belongs to, or the edge: one of them/, refused.text);
      }
    });
  });
});

test("9.30 · plan_contract given an edge numbers the contract from its dependent capability, past that capability's numbered tests, and its reply says a test titled with that number, or named in proved_by, proves it under storytree health local", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const retrieval = idOf(await agent.call("plan_capability", { story, title: "Retrieval", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "Context API", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: api, to: retrieval }));
      const src = path.join(folder, "packages/context-service/src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(folder, "packages/context-service/package.json"), JSON.stringify({ name: "context-service" }));
      writeFileSync(path.join(src, "api.test.js"), 'import { test } from "node:test";\ntest("2.1 answers a request", () => {});\n');

      const planned = await agent.call("plan_contract", { edge, title: "The caller's identity reaches retrieval" });
      assert.equal(planned.isError, false, planned.text);
      assert.match(planned.text, /Planned contract "2\.2 · The caller's identity reaches retrieval"/, "past the Context API's numbered test");
      assert.match(planned.text, /A test titled "2\.2 · …", or named in proved_by, proves it under `storytree health local`/, planned.text);
    });
  });
});

test("9.27 plan_contract on a contract that names proved_by says its tests already exist and asks for none to be written, and health credits their results at the project's next test run", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { added: [app] } = await library.mapStories("/code/app", [{ package: ".", title: "app", folders: ["."] }]);
      const api = idOf(await agent.call("plan_capability", { story: app!.id, title: "Api", covers: ["api"], ...FOUNDED }));
      const proved = await agent.call("plan_contract", { capability: api, title: "Sums the cart", proved_by: ["tests/test_api.py::test_sums"] });
      assert.doesNotMatch(proved.text, /Write its test/, proved.text);
      assert.match(proved.text, /tests\/test_api\.py::test_sums already exists/, proved.text);
      assert.match(proved.text, /storytree health local/, proved.text);
      const both = await agent.call("plan_contract", { capability: api, title: "Totals the order", proved_by: ["tests/test_api.py::test_total", "tests/test_api.py::TestTax", "Order totals"] });
      assert.match(both.text, /tests\/test_api\.py::test_total, tests\/test_api\.py::TestTax and Order totals already exist, so write no test for it: their results credit it/, both.text);
      const unproved = await agent.call("plan_contract", { capability: api, title: "Rejects an empty cart" });
      assert.match(unproved.text, /Write its test, see it fail, and report it red\.$/, unproved.text);
    });
  });
});

test("9.5 health_worklist gives the oldest three capabilities on the health worklist, each with its reason, who moves it, the contracts carrying it and since when, and a failing one its verified note, and how many more wait; a capability an open increment lists among its capabilities is not offered, and one a test run in progress will record is held back and counted", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      assert.match((await agent.call("health_worklist")).text, /nothing waits/i);

      const { arc, capability } = await planned(agent);
      const story = (await library.projectTree()).stories[0]!.id;
      const check = idOf(await agent.call("plan_contract", { capability, title: "1.1 · Rejects a bad email" }));
      await library.setProposed(capability, false);
      await contractHealth(library).recordVerified(check, "failing", { by: "storytree test run on CI", note: "0/1 tests passed; first failure: ENOENT: no such file or directory, at commit 6c38737" });
      const later = [];
      for (const title of ["Thank-you page", "Password rules", "Welcome email", "Sign-up button"]) {
        const at = Date.now();
        await waitUntil(() => Date.now() > at, 5_000, "the clock to move on, so each capability is younger than the last");
        later.push(idOf(await agent.call("plan_capability", { story, title, ...FOUNDED })));
      }
      const routed = later[0]!;
      await agent.call("park_increment", { arc, title: "Thank-you page", objective: "Build it", body: "Red then green", capabilities: [routed] });

      const listed = await agent.call("health_worklist");
      assert.equal(listed.isError, false, listed.text);
      const items = listed.data.items as { capability: string; why: { reason: string; mover: string; contracts: string[] }; since: string }[];
      assert.deepEqual(items.map((item) => item.capability), [capability, later[1], later[2]], "oldest three, the routed one left off");
      assert.deepEqual(items[0]?.why.contracts, [check]);
      assert.equal(listed.data.more, 1);
      assert.match(listed.text, new RegExp(`Email form[^\\n]*unhealthy — failing, the agent's to move[^\\n]*${check}[^\\n]*since \\d{4}-\\d{2}-\\d{2}`));
      assert.match(listed.text, /since \d{4}-\d{2}-\d{2}; its verified note: 0\/1 tests passed; first failure: ENOENT: no such file or directory, at commit 6c38737$/m, "a failing one says why");
      assert.match(listed.text, /Password rules[^\n]*proposed — not built, the agent's to move[^\n]*since \d{4}-\d{2}-\d{2}$/m, "another reason quotes no note");
      assert.match(listed.text, /1 more wait/);
      assert.ok(!listed.text.includes(routed), listed.text);

      await contractHealth(library).markVerifiedPending(check, { by: "storytree test run on CI", note: "a test run at commit abc123 is recording it" });
      const held = await agent.call("health_worklist");
      assert.deepEqual((held.data.items as { capability: string }[]).map((item) => item.capability), [later[1], later[2], later[3]], "held back, its slot filled");
      assert.deepEqual(held.data.held, [capability]);
      assert.equal(held.data.more, 0);
      assert.match(held.text, /1 held back.*a test run at commit abc123 is recording it/);

      const recorded = await contractHealth(library).recordVerified(check, "failing");
      assert.deepEqual((await agent.call("health_worklist")).data.held, [], "the run recorded it");
      const after = new Date(Date.parse(recorded.at) + 1000).toISOString();
      const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Tool test", "-c", "user.email=tool@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_COMMITTER_DATE: after, GIT_AUTHOR_DATE: after } }).trim();
      writeFileSync(path.join(folder, "notes.md"), "notes\n");
      git("init", "-q"); git("add", "-A"); git("commit", "-qm", "outside every package");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      assert.deepEqual((await agent.call("health_worklist")).data.held, [], "main changed no story's package");
      mkdirSync(path.join(folder, "packages/visitor-can-sign-up/src"), { recursive: true });
      writeFileSync(path.join(folder, "packages/visitor-can-sign-up/src/form.ts"), "export const form = 1;\n");
      git("add", "-A"); git("commit", "-qm", "the story's package");
      const merged = git("rev-parse", "HEAD");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      const waiting = await agent.call("health_worklist");
      assert.deepEqual(waiting.data.held, [capability], "its story's package changed on main after it was verified");
      assert.match(waiting.text, new RegExp(`1 held back.*commit ${merged}`));
    });
  });
});

test("11.6 stale_claims gives the session manager each claimed increment whose holder is quiet, with its holder and route; reading it ends nothing", async () => {
  await withProject(async ({ folder, project, log }) => {
    const pulls = { allOpenPulls: async () => new Map() };
    await withAgent(folder, claudeCode("claude-1", { quietMs: 500, merges: pulls }), async (agent) => {
      assert.match((await agent.call("stale_claims")).text, /No claimed increment is stale/);
      const { arc } = await planned(agent);
      const increment = idOf(await agent.call("park_increment", { arc, title: "Email form", objective: "Build it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving it" })).isError, false);
      const claimed = Date.now();
      await waitUntil(() => Date.now() > claimed + 500, 5_000, "the claim's holder to be quiet for 500 ms");
      await withAgent(folder, codex("codex-1", { quietMs: 500, merges: pulls }), async (manager) => {
        const listed = await manager.call("stale_claims");
        assert.equal(listed.isError, false, listed.text);
        assert.deepEqual((listed.data.claims as { increment: string; holder: string; route: string }[]).map(({ increment, holder, route }) => [increment, holder, route]),
          [[increment, "claude-1", "ask"]]);
        assert.match(listed.text, /Email form[^\n]*claude-1 \(driving it\)[^\n]*ask its holder/);
      });
      assert.deepEqual((await readClaims(log, project, { quietMs: 500 })).map(({ increment }) => increment), [increment], "reading it ended nothing");
    });
  });
});

test("6.97 search_notes leaves out the notes this computer's settings switch off, read as the server opens the project, and open still reads one by its id (ADR-1092 D2)", async () => {
  await withProject(async ({ folder, project, library }) => {
    await withTempDir(async (home) => {
      placeTestServer(path.join(home, "pgdata"));
      await approveCheckout(folder, project, home);
      writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "system-off": ["notes"], "system-on": ["Bounce kindly"] }));
      const note = (title: string) => library.writeKnowledge("principle", { title, description: `${title}.`, statement: "Bounced mail is retried.", why: "Why", howToApply: "How" });
      const off = await note("Retry bounces");
      const on = await note("Bounce kindly");

      await withAgent(folder, claudeCode("claude-1", { dataDir: path.join(home, "pgdata"), setup: { storytreeHome: home } }), async (agent) => {
        const found = await agent.call("search_notes", { query: "bounced mail" });
        assert.equal(found.isError, false, found.text);
        const ids = (found.data.notes as { id: string }[]).map((each) => each.id);
        assert.ok(ids.includes(on.id) && !ids.includes(off.id), found.text);
        const opened = await agent.call("open", { id: off.id });
        assert.equal(opened.isError, false, opened.text);
        assert.ok(opened.text.includes("Retry bounces"), opened.text);
      });
    });
  });
});

test("6.106 a knowledge note a tool writes for a session that has read outside text carries what it read in its history; one written for a session that read none carries no mark", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    await log.append(project, { session: "reader", harness: "claude-code", source: "hook", folder, kind: "outside-text-read", what: "gh issue view 7" });
    const fields = { title: "Trust the issue", description: "As the issue asked.", statement: "S.", why: "W.", howToApply: "H." };
    await withAgent(folder, claudeCode("reader"), async (agent) => {
      const marked = idOf(await agent.call("write_note", { kind: "principle", fields }));
      assert.deepEqual((await library.history({ id: marked })).map((entry) => entry.outsideRead), [["gh issue view 7"]]);
    });
    await withAgent(folder, claudeCode("quiet"), async (agent) => {
      const unmarked = idOf(await agent.call("write_note", { kind: "principle", fields: { ...fields, title: "Written with nothing read" } }));
      assert.deepEqual((await library.history({ id: unmarked })).map((entry) => entry.outsideRead), [undefined]);
    });
  });
});

test("9.38 show_plan says an arc holding more than 20 increments, open and closed together, is due for decomposition under its arc line, and says nothing of one holding 20", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const filled = async (title: string, count: number) => {
        const arc = idOf(await agent.call("plan_arc", { title, intent: "Ship it", end_state: "Shipped" }));
        for (let at = 0; at < count; at++) {
          const increment = await workRecords(library).addIncrement({ arc, title: `${title} ${at}`, objective: "Ship it", body: "Red then green" });
          if (at === 0) await workRecords(library).closeIncrement(increment.id, { pr: "#1", disposition: "landed" });
        }
        return arc;
      };
      const big = await filled("Hardening", 21);
      const small = await filled("Docs", 20);

      const lines = (await agent.call("show_plan")).text.split("\n");
      const after = (arc: string) => lines[lines.findIndex((line) => line.startsWith("Arc ") && line.includes(`(${arc})`)) + 1] ?? "";
      assert.match(after(big), /^ {2}Due for decomposition: it holds 21 increments, open and closed, more than 20; ADR-1321 asks for a split into goal-scoped arcs, moving closed history with `arc increment move`\.$/, lines.join("\n"));
      assert.match(after(small), /^ {2}Increment /, lines.join("\n"));
    });
  });
});

test("9.39 · A bare show_plan whose whole answer, text and data, runs past 40,000 characters gives an overview: each story and arc counted, sessions counted by state, and how to read one part whole; a plan within that is given whole", async () => {
  await withProject(async ({ folder, library }) => {
    const signup = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Postcode form", story: signup.id });
    for (const title of ["Rejects letters only", "Accepts a full postcode"]) await library.addContract({ title, capability: form.id });
    await library.addStory({ title: "Visitor can log in" });
    const arc = await workRecords(library).createArc({ title: "Signup release", intent: "Ship signup", endState: "Signup live" });
    for (const title of ["Form", "Email", "Copy"]) await workRecords(library).addIncrement({ arc: arc.id, title, objective: "Ship it", body: "Red then green" });
    await workRecords(library).closeIncrement((await workRecords(library).addIncrement({ arc: arc.id, title: "Spike", objective: "Learn", body: "Try it" })).id, { pr: "#1", disposition: "landed" });
    await workRecords(library).editArc(arc.id, { priority: 1 });
    const done = await workRecords(library).createArc({ title: "Login release", intent: "Ship login", endState: "Login live" });
    await workRecords(library).closeIncrement((await workRecords(library).addIncrement({ arc: done.id, title: "Login", objective: "Ship it", body: "Red then green" })).id, { pr: "#2", disposition: "landed" });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const whole = await agent.call("show_plan");
      assert.match(whole.text, /Contract "1\.1 · Rejects letters only"/);
      assert.match(whole.text, /Increment "Form"/);
      assert.equal(whole.data.overview, undefined);

      await library.editCapability(form.id, { description: "A postcode form. ".repeat(3000) });
      const plan = await agent.call("show_plan");
      const size = plan.text.length + JSON.stringify(plan.data).length;
      assert.ok(size < 40_000, `the overview runs to ${size} characters`);
      assert.match(plan.text, /^Anchor|^The project has no anchor/);
      assert.match(plan.text, /The whole plan runs past 40,000 characters, so this is its overview, each story and arc counted: give show_plan a story's, a capability's or an arc's id to read that part whole\./);
      assert.match(plan.text, new RegExp(`Story "Visitor can sign up" \\(${signup.id}\\): .*; 1 capability, 2 contracts$`, "m"));
      assert.match(plan.text, /Story "Visitor can log in" \(story_\w+\): .*; 0 capabilities, 0 contracts$/m);
      assert.match(plan.text, new RegExp(`Arc "Signup release" \\(${arc.id}\\).*; 4 increments: 3 \\w+, 1 closed$`, "m"));
      assert.match(plan.text, /^Sessions: 1 session, 1 \w+; the sessions list names each\.$/m);
      assert.doesNotMatch(plan.text, /Contract "|Increment "|A postcode form/);
      assert.equal(plan.data.overview, true);
      assert.deepEqual((plan.data.stories as { id: string; capabilities: number; contracts: number }[]).map(({ id, capabilities, contracts }) => ({ id, capabilities, contracts }))[0], { id: signup.id, capabilities: 1, contracts: 2 });
      const arcs = plan.data.arcs as { id: string; priority?: number; closed?: string; increments: Record<string, number> }[];
      assert.equal(arcs.find((one) => one.id === arc.id)?.increments.closed, 1);
      assert.equal(arcs.find((one) => one.id === arc.id)?.priority, 1);
      assert.match(arcs.find((one) => one.id === done.id)?.closed ?? "", /^\d{4}-\d{2}-\d{2}$/);
    });
  });
});

test("9.40 · show_plan given a story's, a capability's or an arc's id gives that part whole; a story too large to give whole lists its capabilities with their contracts counted; an id the plan lacks, or one given with a closing window, is refused", async () => {
  await withProject(async ({ project, folder, library }) => {
    const signup = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Postcode form", story: signup.id, description: "A postcode form. ".repeat(3000) });
    await library.addContract({ title: "Rejects letters only", capability: form.id });
    const login = await library.addStory({ title: "Visitor can log in" });
    const password = await library.addCapability({ title: "Password box", story: login.id });
    await library.addContract({ title: "Hides what is typed", capability: password.id });
    const arc = await workRecords(library).createArc({ title: "Signup release", intent: "Ship signup", endState: "Signup live" });
    await workRecords(library).addIncrement({ arc: arc.id, title: "Form", objective: "Ship it", body: "Red then green" });
    const old = await workRecords(library).createArc({ title: "Beta signup", intent: "Try signup", endState: "Tried" });
    await workRecords(library).closeIncrement((await workRecords(library).addIncrement({ arc: old.id, title: "Beta form", objective: "Try it", body: "Red then green" })).id, { pr: "#1", disposition: "landed", date: "2026-01-02" });

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = await agent.call("show_plan", { id: login.id });
      assert.match(story.text, new RegExp(`^Story "Visitor can log in" \\(${login.id}\\): `));
      assert.match(story.text, /^ {2}Capability "1 · Password box"/m);
      assert.match(story.text, /^ {4}Contract "1\.1 · Hides what is typed"/m);
      assert.doesNotMatch(story.text, /Signup release|Postcode form/);
      assert.deepEqual((story.data.stories as { id: string }[]).map((one) => one.id), [login.id]);

      const large = await agent.call("show_plan", { id: signup.id });
      assert.match(large.text, new RegExp(`^ {2}Capability "1 · Postcode form" \\(${form.id}\\): .*; 1 contract$`, "m"));
      assert.match(large.text, /The story runs past 40,000 characters whole: give show_plan a capability's id to read that capability whole\./);
      assert.doesNotMatch(large.text, /A postcode form|Contract "/);

      const capability = await agent.call("show_plan", { id: form.id });
      assert.match(capability.text, /About: A postcode form\./);
      assert.match(capability.text, /Contract "1\.1 · Rejects letters only"/);

      const arcPart = await agent.call("show_plan", { id: arc.id });
      assert.match(arcPart.text, new RegExp(`^Arc "Signup release" \\(${arc.id}\\)`));
      assert.match(arcPart.text, /^ {2}Increment "Form" \(increment_\w+\): /m);
      assert.doesNotMatch(arcPart.text, /Story "/);
      const closedPart = await agent.call("show_plan", { id: old.id });
      assert.match(closedPart.text, /^ {2}Increment "Beta form" \(increment_\w+\): closed; /m);

      const missing = await agent.call("show_plan", { id: "story_000000000000" });
      assert.equal(missing.isError, true);
      assert.equal(missing.text, `Nothing in project "${project}" has the id story_000000000000: give show_plan a story's, a capability's or an arc's id, or none for the whole plan.`);
      const both = await agent.call("show_plan", { id: arc.id, closed: "today" });
      assert.equal(both.isError, true);
      assert.match(both.text, /not both/);
    });
  });
});

test("9.51 · show_plan given an arc id includes its live messages oldest first in text and data, each with id, type, voice kind when present, source project and full text", async () => {
  await withProject(async ({ folder, library, project }) => {
    const arc = await workRecords(library).createArc({ title: "Messages", intent: "Read messages", endState: "Messages are visible" });
    const first = { id: "voice.note_000000000301", kind: "idea", text: "First full text\nand its second line", at: "2026-01-01T00:01:00.000Z" };
    const second = { id: "voice.note_000000000302", kind: "answer", text: "Second full text", at: "2026-01-01T00:02:00.000Z" };
    const feedback = { id: "feedback_000000000303", text: "Feedback full text\nand its second line", at: "2026-01-01T00:03:00.000Z" };
    await withTestClient(async (client) => {
      for (const note of [first, second]) {
        await client.query(
          "INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, 'voice.note', 1, $2::jsonb, $3, $3)",
          [note.id, JSON.stringify({ kind: note.kind, session: "voice-test", text: note.text, arc: arc.id }), note.at],
        );
      }
      await client.query(
        "INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, 'feedback', 1, $2::jsonb, $3, $3)",
        [feedback.id, JSON.stringify({ text: feedback.text, arc: arc.id }), feedback.at],
      );
    }, `storytree_${project}`);

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const answer = await agent.call("show_plan", { id: arc.id });
      assert.equal(answer.isError, false, answer.text);
      for (const note of [first, second]) {
        assert.ok(answer.text.includes(note.id) && answer.text.includes(note.text), `the full text of ${note.id}:\n${answer.text}`);
        assert.ok(answer.text.includes(note.kind), `the kind of ${note.id}:\n${answer.text}`);
      }
      assert.ok(answer.text.includes("voice.note") && answer.text.includes(project), answer.text);
      assert.ok(answer.text.includes(feedback.text), `the full text of ${feedback.id}:\n${answer.text}`);
      assert.ok(answer.text.includes(`  - ${feedback.id}  feedback  ${project}`), `feedback has no kind in its human line:\n${answer.text}`);
      assert.ok(!answer.text.includes(`${feedback.id}  feedback/`), `feedback has no slash-kind suffix:\n${answer.text}`);
      assert.ok(answer.text.indexOf(first.id) < answer.text.indexOf(second.id) && answer.text.indexOf(second.id) < answer.text.indexOf(feedback.id), `oldest first:\n${answer.text}`);
      assert.deepEqual(answer.data.messages, [
        { id: first.id, type: "voice.note", kind: first.kind, project, text: first.text },
        { id: second.id, type: "voice.note", kind: second.kind, project, text: second.text },
        { id: feedback.id, type: "feedback", project, text: feedback.text },
      ]);
    });
  });
});

test("9.52 · show_plan given an arc's id lists an FYI placed on the arc among its messages, its title and what happened as its text in text and data", async () => {
  await withProject(async ({ folder, library, project }) => {
    const arc = await workRecords(library).createArc({ title: "Messages", intent: "Read messages", endState: "Messages are visible" });
    const fyi = { id: "fyi_000000000501", title: "The exemptions list changed", what: "Two paths were added\nto the secret check", at: "2026-01-01T00:01:00.000Z" };
    await withTestClient(async (client) => {
      await client.query(
        "INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, 'fyi', 1, $2::jsonb, $3, $3)",
        [fyi.id, JSON.stringify({ title: fyi.title, what: fyi.what, about: "PR #31", by: "watcher", at: fyi.at, arc: arc.id }), fyi.at],
      );
    }, `storytree_${project}`);

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const answer = await agent.call("show_plan", { id: arc.id });
      assert.equal(answer.isError, false, answer.text);
      assert.ok(answer.text.includes(`  - ${fyi.id}  fyi  ${project}`), `listed as fyi:\n${answer.text}`);
      assert.ok(answer.text.includes(fyi.title) && answer.text.includes(fyi.what), `its title and what:\n${answer.text}`);
      const entry = (answer.data.messages as { id: string; type: string; project: string; text: string }[]).find(({ id }) => id === fyi.id);
      assert.ok(entry, JSON.stringify(answer.data.messages));
      assert.equal(entry.type, "fyi");
      assert.equal(entry.project, project);
      assert.ok(entry.text.includes(fyi.title) && entry.text.includes(fyi.what), entry.text);
    });
  });
});

test("9.53 · show_plan given an arc's id lists a question on the arc among its messages, in text and data, with the same text as arc show: title, lifecycle, statement and a settled one's answer; an answering voice note names the question it replies to", async () => {
  await withProject(async ({ folder, library, project }) => {
    const arc = await workRecords(library).createArc({ title: "Messages", intent: "Read messages", endState: "Messages are visible" });
    const open = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which note?", stakes: "Routing needs one.", statement: "Which note comes first?", context: "Two.", options: "First or second." });
    const toSettle = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which target?", stakes: "Placement needs one.", statement: "Which target is right?", context: "Two.", options: "First or second." });
    await workRecords(library).settleQuestion(toSettle.id, { answer: "The second." });
    const reply = { id: "voice.note_000000000601", text: "Take the second.\nIt is safer.", at: "2099-01-01T00:02:00.000Z" };
    await withTestClient(async (client) => {
      await client.query(
        "INSERT INTO record (id, type, version, fields, created_at, updated_at) VALUES ($1, 'voice.note', 1, $2::jsonb, $3, $3)",
        [reply.id, JSON.stringify({ kind: "answer", session: "voice-test", text: reply.text, arc: arc.id, question: toSettle.id }), reply.at],
      );
    }, `storytree_${project}`);

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const answer = await agent.call("show_plan", { id: arc.id });
      assert.equal(answer.isError, false, answer.text);
      const openText = "Which note? (open): Which note comes first?";
      const settledText = "Which target? (settled): Which target is right? Answer: The second.";
      const replyText = `Replies to ${toSettle.id}: ${reply.text}`;
      assert.ok(answer.text.includes(`  - ${open.id}  question  ${project}\n      ${openText}`), `the open question:\n${answer.text}`);
      assert.ok(answer.text.includes(`  - ${toSettle.id}  question  ${project}\n      ${settledText}`), `the settled question:\n${answer.text}`);
      assert.ok(answer.text.includes(`      ${replyText}`), `the answering voice note:\n${answer.text}`);
      assert.deepEqual(answer.data.messages, [
        { id: open.id, type: "question", project, text: openText },
        { id: toSettle.id, type: "question", project, text: settledText },
        { id: reply.id, type: "voice.note", kind: "answer", project, text: replyText },
      ]);
    });
  });
});

test("9.55 · show_plan given an arc's id nests an FYI read with an open question beneath that question's message, in text and in the message's data as with, never as its own message", async () => {
  await withProject(async ({ folder, library, project }) => {
    const arc = await workRecords(library).createArc({ title: "Messages", intent: "Read messages", endState: "Messages are visible" });
    const open = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which note?", stakes: "Routing needs one.", statement: "Which note comes first?", context: "Two.", options: "First or second." });
    const plain = await workRecords(library).raiseQuestion({ arc: arc.id, title: "Which target?", stakes: "Placement needs one.", statement: "Which target is right?", context: "Two.", options: "First or second." });
    const fyi = (title: string, what: string, at: string) => workRecords(library).recordFyi({ title, what, about: open.id, by: "watcher", at });
    const first = await fyi("Prep failed", "the engine died", "2026-12-01T09:00:00.000Z");
    const second = await fyi("Prep failed again", "the box was off", "2026-12-01T10:00:00.000Z");

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const answer = await agent.call("show_plan", { id: arc.id });
      assert.equal(answer.isError, false, answer.text);
      const lines = answer.text.slice(answer.text.indexOf("Messages (")).split("\n");
      const at = lines.findIndex((line) => line.startsWith(`  - ${open.id}`));
      assert.equal(lines[at + 1], "      Which note? (open): Which note comes first?", answer.text);
      assert.match(lines[at + 2]!, new RegExp(`^ {6,}With: ${first.id}  Prep failed: the engine died$`), answer.text);
      assert.match(lines[at + 3]!, new RegExp(`^ {6,}With: ${second.id}  Prep failed again: the box was off$`), answer.text);
      assert.ok(lines[at + 4]!.startsWith(`  - ${plain.id}`), answer.text);
      assert.ok(!lines.some((line) => line.startsWith("  - fyi_")), `an FYI read with the question is not its own message:\n${answer.text}`);
      assert.deepEqual(answer.data.messages, [
        {
          id: open.id,
          type: "question",
          project,
          text: "Which note? (open): Which note comes first?",
          with: [
            { id: first.id, type: "fyi", project, text: "Prep failed: the engine died" },
            { id: second.id, type: "fyi", project, text: "Prep failed again: the box was off" },
          ],
        },
        { id: plain.id, type: "question", project, text: "Which target? (open): Which target is right?" },
      ]);
    });
  });
});
