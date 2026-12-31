import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { test } from "node:test";
import { connect } from "@storytree/library";
import { librarianTools } from "@storytree/library/librarian";
import { nameThisMachine } from "@storytree/session-management/machines";
import { claim } from "@storytree/session-management";
import { claudeCode, idOf, withAgent } from "../testing/agent.js";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, projectDatabase, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { FOUNDED, planned, withProject } from "../testing/tool-world.js";

test("12.1 import_project imports a folder into the project as imported stories, one per package, naming each with the count of capabilities drawn from its code and asking the agent to name and describe them, never to merge, split or redraw them; a folder inside the project gets a readable refusal and nothing is written", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "packages", "cart"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    writeFileSync(path.join(shop, "packages", "cart", "package.json"), JSON.stringify({ name: "@shop/cart" }));
    writeFileSync(path.join(shop, "packages", "cart", "index.js"), "export const cart = 1;\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const imported = await agent.call("import_project", { folder: "../shop" });
      assert.equal(imported.isError, false, imported.text);
      const stories = (await library.list("story")).filter((story) => story.fields.mapped !== undefined);
      assert.deepEqual(stories.map((story) => story.fields.title), ["@shop/cart"]);
      assert.ok(imported.text.includes(stories[0]!.id), imported.text);
      assert.match(imported.text, /: 1 imported stories added: /, "the reply calls the import's stories imported");
      assert.ok(imported.text.includes(`"@shop/cart" (${stories[0]!.id}), capabilities drawn: 1`), imported.text);
      assert.match(imported.text, /Name and describe each capability storytree drew with edit_plan/, imported.text);
      assert.match(imported.text, /Do not merge, split or redraw them/, imported.text);
      assert.doesNotMatch(imported.text, /map (its|their) capabilities by reading it/, "every story added is one storytree reads");

      mkdirSync(path.join(folder, "vendor"));
      writeFileSync(path.join(folder, "vendor", "package.json"), JSON.stringify({ name: "vendor" }));
      const inside = await agent.call("import_project", { folder: "vendor" });
      assert.equal(inside.isError, true);
      assert.match(inside.text, /inside storytree project/);
      assert.equal((await library.list("story")).length, stories.length, "nothing was written");
    });
  });
});

test("9.23 · plan_story in a project whose folder declares a JavaScript, TypeScript or Python package no story stands for is refused, naming each and import_project; once imported it plans a story for a new package (regression: four task-shaped stories on checkbox, 2026-11-04)", async () => {
  await withProject(async ({ folder, library }) => {
    writeFileSync(path.join(folder, "pyproject.toml"), "[project]\nname = \"checkbox\"\nversion = \"0.1.0\"\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const refused = await agent.call("plan_story", { title: "Task 1: ingest contracts", ...FOUNDED });
      assert.equal(refused.isError, true, refused.text);
      assert.match(refused.text, /"checkbox"/);
      assert.match(refused.text, /import_project/);
      assert.equal((await library.list("story")).length, 0, "nothing was written");

      assert.equal((await agent.call("import_project", { folder: "." })).isError, false);
      const planned = await agent.call("plan_story", { title: "Review dashboard", ...FOUNDED });
      assert.equal(planned.isError, false, planned.text);
    });
  });
  await withProject(async ({ folder, library }) => {
    writeFileSync(path.join(folder, "package.json"), JSON.stringify({ workspaces: ["packages/*"] }));
    for (const name of ["cart", "till"]) {
      mkdirSync(path.join(folder, "packages", name), { recursive: true });
      writeFileSync(path.join(folder, "packages", name, "package.json"), JSON.stringify({ name }));
    }
    await library.mapStories(folder, [{ package: "packages/cart", title: "cart", folders: ["packages/cart"] }]);
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const planned = await agent.call("plan_story", { title: "Loyalty card", ...FOUNDED });
      assert.equal(planned.isError, false, planned.text);
    });
  });
});

test("12.4 import_project on a folder already imported says the commit recorded before and now, counts the files changed between them naming up to ten of each, and names each capability the redraw from its code added and retired", async () => {
  await withProject(async ({ folder, library }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "src"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    writeFileSync(path.join(shop, "src", "menu.ts"), "export const menu = 1;\n");
    git(shop, "init", "-q");
    git(shop, "add", ".");
    git(shop, "commit", "-qm", "one");
    git(shop, "remote", "add", "origin", "https://github.com/shop/shop.git");
    const one = git(shop, "rev-parse", "HEAD").trim();
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const first = await agent.call("import_project", { folder: "../shop" });
      assert.doesNotMatch(first.text, /commit/, "a first import has no commit before it to compare");
      const [story] = (await library.list("story")).filter((found) => found.fields.mapped !== undefined);
      const menu = (await library.list("capability")).find((capability) => capability.fields.story === story!.id && capability.fields.covers?.includes("src/menu.ts"))!;
      assert.match((await agent.call("import_project", { folder: "../shop" })).text, new RegExp(`The commit did not move: ${one.slice(0, 12)}`));

      for (let file = 1; file <= 12; file += 1) writeFileSync(path.join(shop, "src", `f${String(file).padStart(2, "0")}.ts`), "export {};\n");
      git(shop, "rm", "-q", "src/menu.ts");
      git(shop, "add", "-A");
      git(shop, "commit", "-qm", "two");
      const two = git(shop, "rev-parse", "HEAD").trim();
      const again = await agent.call("import_project", { folder: "../shop" });
      assert.equal(again.isError, false, again.text);
      assert.match(again.text, new RegExp(`The commit moved from ${one.slice(0, 12)} to ${two.slice(0, 12)}`));
      assert.match(again.text, /12 added, 0 changed, 1 removed/);
      assert.match(again.text, /added: src\/f01\.ts, .*src\/f10\.ts, and 2 more/);
      assert.doesNotMatch(again.text.split("\n").find((line) => line.startsWith("  added: "))!, /src\/f11\.ts/, "the files line names ten");
      assert.match(again.text, /removed: src\/menu\.ts/);
      assert.match(again.text, new RegExp(`Story "shop" \\(${story!.id}\\) is redrawn from its code`));
      assert.match(again.text, new RegExp(`retired "1 · src/menu\\.ts" \\(${menu.id}\\)`));
      const f01 = (await library.list("capability")).find((capability) => capability.fields.story === story!.id && capability.fields.covers?.includes("src/f01.ts"))!;
      assert.match(again.text, new RegExp(`added "\\d+ · src/f01\\.ts" \\(${f01.id}\\)`));
    });
  });
});

test("map 3.8 focus answers for an imported story from the folder this machine imports it from", async () => {
  await withProject(async ({ folder }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "src"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    writeFileSync(path.join(shop, "src", "index.ts"), "export const shop = 1;\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      assert.equal((await agent.call("import_project", { folder: "../shop" })).isError, false);
      const focused = await agent.call("focus", { select: "file:src/index.ts", up: 1, mode: "show" });
      assert.equal(focused.isError, false, focused.text);
      assert.match(focused.text, /Imported: 2/);
      assert.match(focused.text, /story\s+story_\w+\s+shop\s+\[imported\]/);
    });
  });
});

test("map 3.9 focus with crossing counts the imports across a line in an imported island, and lists them on show", async () => {
  await withProject(async ({ folder }) => {
    const shop = path.join(folder, "..", "shop");
    mkdirSync(path.join(shop, "src", "ui"), { recursive: true });
    writeFileSync(path.join(shop, "package.json"), JSON.stringify({ name: "shop" }));
    writeFileSync(path.join(shop, "src", "ui", "menu.ts"), "export const menu = 1;\n");
    writeFileSync(path.join(shop, "src", "index.ts"), "import { menu } from \"./ui/menu.js\";\nexport const shop = menu;\n");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      assert.equal((await agent.call("import_project", { folder: "../shop" })).isError, false);
      const counted = await agent.call("focus", { crossing: ["src/ui"] });
      assert.equal(counted.isError, false, counted.text);
      assert.match(counted.text, /In, from the island's other files: 1 file, 1 import/);
      const shown = await agent.call("focus", { crossing: ["src/ui"], select: "story:shop", mode: "show" });
      assert.match(shown.text, /in\s+island\s+src\/index\.ts -> src\/ui\/menu\.ts/);
      const neither = await agent.call("focus", {});
      assert.equal(neither.isError, true);
    });
  });
});

test("10.15 edit_plan records the escape an increment fixes, the change that caused it (a pull request with its merge commit) and the story it hit, its \"none\" clears it, and a story that is not live or a pull request without its commit is refused with nothing written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story } = await planned(agent);
      const fix = idOf(await agent.call("park_increment", { arc, title: "Fix sign-up", objective: "Mend it", body: "Red then green" }));
      const escapeOf = async () => ((await library.get(fix))?.fields as { escape?: unknown }).escape;

      assert.equal(idOf(await agent.call("edit_plan", { id: fix, escape: { caused_by: "#1234", commit: "9807a1e", story } })), fix);
      assert.deepEqual(await escapeOf(), { causedBy: "#1234", commit: "9807a1e", story });

      for (const escape of [{ caused_by: "#99", commit: "9807a1e", story: arc }, { caused_by: "#99", story }]) {
        const refused = await agent.call("edit_plan", { id: fix, escape });
        assert.equal(refused.isError, true);
      }
      assert.deepEqual(await escapeOf(), { causedBy: "#1234", commit: "9807a1e", story }, "nothing written");

      assert.equal(idOf(await agent.call("edit_plan", { id: fix, escape: "none" })), fix);
      assert.equal(await escapeOf(), undefined);
    });
  });
});

test("10.13 park_increment and edit_plan set an increment's machine to a machine Machines knows, edit_plan's \"none\" clears it, and an unknown name is refused with nothing written; \"cloud\" names a cloud container, and clear_wait on its owner wait says the pool never starts it", async () => {
  await withProject(async ({ folder, library }) => {
    const mint = `m-${randomBytes(4).toString("hex")}`;
    const storytree = await connect({ url: testServerUrl() });
    try {
      await withTempDir((home) => nameThisMachine(storytree, mint, { home, host: `host-${randomBytes(4).toString("hex")}` }));
    } finally {
      await storytree.close();
    }
    const unknown = `m-${randomBytes(4).toString("hex")}`;
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const machineOf = async (id: string) => ((await library.get(id))?.fields as { machine?: string }).machine;
      const installer = idOf(await agent.call("park_increment", { arc, title: "Installer", objective: "Install", body: "Red then green", machine: mint }));
      assert.equal(await machineOf(installer), mint);

      const before = (await workRecords(library).arcView(arc))?.increments.length;
      const refusedPark = await agent.call("park_increment", { arc, title: "Elsewhere", objective: "Install", body: "Red then green", machine: unknown });
      assert.equal(refusedPark.isError, true);
      assert.match(refusedPark.text, new RegExp(`no machine is called "${unknown}"`));
      assert.equal((await workRecords(library).arcView(arc))?.increments.length, before, "nothing parked");

      const refusedEdit = await agent.call("edit_plan", { id: installer, machine: unknown });
      assert.equal(refusedEdit.isError, true);
      assert.equal(await machineOf(installer), mint, "nothing written");

      assert.equal(idOf(await agent.call("edit_plan", { id: installer, machine: "none" })), installer);
      assert.equal(await machineOf(installer), undefined);
      assert.equal(idOf(await agent.call("edit_plan", { id: installer, machine: mint })), installer);
      assert.equal(await machineOf(installer), mint);

      const proof = idOf(await agent.call("park_increment", { arc, title: "Cloud proof", objective: "Prove it in a cloud container", body: "Red then green", machine: "cloud" }));
      assert.equal(await machineOf(proof), "cloud");
      assert.equal((await agent.call("set_wait", { waiter: proof, for: "owner", note: "start a cloud session", why: "it unblocks the work" })).isError, false);
      const unwaited = await agent.call("clear_wait", { waiter: proof, for: "owner", reason: "he gave the cloud container its key" });
      assert.equal(unwaited.isError, false, unwaited.text);
      assert.match(unwaited.text, /cloud container[\s\S]*the pool never starts it/);
      assert.doesNotMatch(unwaited.text, /pool may start it/);
    });
  });
});

test("10.76 park_increment's estimate_hours stores estimateHours in the write that parks the increment, edit_plan's estimate_hours sets it and \"none\" clears it, open reads it back, and zero or a negative is refused with nothing written or parked", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const base = { arc, objective: "Install", body: "Red then green" };
      const heldOf = async (id: string) => {
        const read = await agent.call("open", { id, field: "estimateHours" });
        return read.isError ? undefined : read.text;
      };

      const parked = await agent.call("park_increment", { ...base, title: "Installer", estimate_hours: 1.5 });
      assert.equal(parked.isError, false, parked.text);
      const installer = idOf(parked);
      assert.equal(((await library.get(installer))?.fields as { estimateHours?: number }).estimateHours, 1.5);
      assert.equal(await heldOf(installer), "1.5");

      assert.equal(idOf(await agent.call("edit_plan", { id: installer, estimate_hours: 6 })), installer);
      assert.equal(((await library.get(installer))?.fields as { estimateHours?: number }).estimateHours, 6);
      assert.equal(await heldOf(installer), "6");

      const count = (await workRecords(library).arcView(arc))?.increments.length;
      const history = await library.history({ id: installer });
      for (const bad of [0, -3]) {
        const refusedPark = await agent.call("park_increment", { ...base, title: "Elsewhere", estimate_hours: bad });
        assert.equal(refusedPark.isError, true, `${bad}: ${refusedPark.text}`);
        const refusedEdit = await agent.call("edit_plan", { id: installer, estimate_hours: bad });
        assert.equal(refusedEdit.isError, true, `${bad}: ${refusedEdit.text}`);
      }
      assert.equal((await workRecords(library).arcView(arc))?.increments.length, count, "nothing parked");
      assert.deepEqual(await library.history({ id: installer }), history, "nothing written");

      assert.equal(idOf(await agent.call("edit_plan", { id: installer, estimate_hours: "none" })), installer);
      assert.equal("estimateHours" in ((await library.get(installer))?.fields as object), false, "the field is absent, not null");
      assert.equal(await heldOf(installer), undefined);

      const plain = idOf(await agent.call("park_increment", { ...base, title: "Plain" }));
      assert.equal("estimateHours" in ((await library.get(plain))?.fields as object), false, "an increment parked without an estimate carries none");
    });
  });
});

const sortedByIncrement = (list: readonly { increment: string }[] | undefined) => [...(list ?? [])].sort((a, b) => a.increment.localeCompare(b.increment));

test("10.85 · queue_increment and close_increment take overtakes, each earlier increment whole or in part with what no longer holds, and record it; close_increment keeps the others already named", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const base = { arc, objective: "Grow", body: "Red then green" };
      const queue = async (title: string, more: Record<string, unknown> = {}) => idOf(await agent.call("queue_increment", { ...base, title, ...more }));
      const [stream, land, rain] = [await queue("Stream"), await queue("Land"), await queue("Rain")];
      const overtakesOf = async (id: string) => sortedByIncrement(((await library.get(id))?.fields as { overtakes?: { increment: string }[] }).overtakes);

      const newer = await queue("Dry bed", { overtakes: [{ increment: stream, extent: "part", no_longer_holds: "The stream no longer floods" }, { increment: land, extent: "whole", no_longer_holds: "Land is not shaped" }] });
      assert.deepEqual(await overtakesOf(newer), sortedByIncrement([{ increment: stream, extent: "part", noLongerHolds: "The stream no longer floods" }, { increment: land, extent: "whole", noLongerHolds: "Land is not shaped" }] as never[]));

      const closed = await agent.call("close_increment", { increment: newer, disposition: "landed", pr: "#12", overtakes: [{ increment: stream, extent: "whole", no_longer_holds: "There is no stream" }, { increment: rain, extent: "part", no_longer_holds: "Rain falls only near her" }] });
      assert.equal(closed.isError, false, closed.text);
      assert.deepEqual(await overtakesOf(newer), sortedByIncrement([
        { increment: stream, extent: "whole", noLongerHolds: "There is no stream" },
        { increment: land, extent: "whole", noLongerHolds: "Land is not shaped" },
        { increment: rain, extent: "part", noLongerHolds: "Rain falls only near her" },
      ] as never[]));
    });
  });
});

test("9.64 · edit_plan takes an increment's overtakes, open or closed, replacing the list, and an empty list clears it", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const base = { arc, objective: "Grow", body: "Red then green" };
      const queue = async (title: string, more: Record<string, unknown> = {}) => idOf(await agent.call("queue_increment", { ...base, title, ...more }));
      const [stream, land] = [await queue("Stream"), await queue("Land")];
      const open = await queue("Dry bed");
      const done = await queue("Hotfix", { outcome: { disposition: "landed", pr: "#3" } });
      const overtakesOf = async (id: string) => ((await library.get(id))?.fields as { overtakes?: unknown[] }).overtakes ?? [];
      const edit = async (id: string, overtakes: unknown[]) => {
        const edited = await agent.call("edit_plan", { id, overtakes });
        assert.equal(edited.isError, false, edited.text);
      };

      for (const id of [open, done]) {
        await edit(id, [{ increment: stream, extent: "part", no_longer_holds: "The stream no longer floods" }]);
        assert.deepEqual(await overtakesOf(id), [{ increment: stream, extent: "part", noLongerHolds: "The stream no longer floods" }]);
        await edit(id, [{ increment: land, extent: "whole", no_longer_holds: "Land is not shaped" }]);
        assert.deepEqual(await overtakesOf(id), [{ increment: land, extent: "whole", noLongerHolds: "Land is not shaped" }], "the list is replaced");
        await edit(id, []);
        assert.deepEqual(await overtakesOf(id), []);
      }
    });
  });
});

test("10.24 · park_increment takes pool \"never\" and stores it in the same write that parks the increment, any other pool value is refused with nothing parked, and an increment parked without it carries no pool", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const fieldsOf = async (id: string) => (await library.get(id))?.fields as { pool?: string };
      const base = { arc, objective: "Plant", body: "Red then green" };

      const scratch = await agent.call("park_increment", { ...base, title: "Scratch", pool: "never" });
      assert.equal(scratch.isError, false, scratch.text);
      assert.equal((await fieldsOf(idOf(scratch))).pool, "never");

      const ordinary = await agent.call("park_increment", { ...base, title: "Ordinary" });
      assert.equal(ordinary.isError, false, ordinary.text);
      assert.equal("pool" in (await fieldsOf(idOf(ordinary))), false, "an increment parked without pool carries none");

      const before = (await workRecords(library).arcView(arc))?.increments.length;
      const refused = await agent.call("park_increment", { ...base, title: "Sometimes", pool: "sometimes" });
      assert.equal(refused.isError, true, refused.text);
      assert.equal((await workRecords(library).arcView(arc))?.increments.length, before, "nothing parked");
    });
  });
});

test("9.15 edit_plan on project-anchor writes the project's what and audience, a half at a time, and refuses any other field with nothing written; a story takes no audience (ADR-1085 D1, ADR-1096)", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED }));
      const written = await library.history({ id: story });
      assert.equal((await agent.call("edit_plan", { id: story, audience: "first-time visitors" })).isError, true, "a story has no audience");
      assert.deepEqual(await library.history({ id: story }), written, "nothing was written");

      const what = await agent.call("edit_plan", { id: "project-anchor", what: "a shop builder" });
      assert.equal(what.isError, false, what.text);
      assert.deepEqual(await library.anchor(), { what: "a shop builder" });
      assert.equal((await agent.call("edit_plan", { id: "project-anchor", audience: "small shops" })).isError, false);
      assert.deepEqual(await library.anchor(), { what: "a shop builder", audience: "small shops" });

      const history = await library.history({ id: "project-anchor" });
      for (const wrong of [{ title: "Shop" }, { what: "" }, {}]) assert.equal((await agent.call("edit_plan", { id: "project-anchor", ...wrong })).isError, true, JSON.stringify(wrong));
      assert.equal((await agent.call("edit_plan", { id: story, what: "a shop" })).isError, true, "a story has no what");
      assert.deepEqual(await library.history({ id: "project-anchor" }), history, "nothing was written");
    });
  });
});

test("9.16 show_plan says the project's anchor first (or that it has none), and a plan-health line naming only the anchor's missing half, which fails nothing; it names no story for an audience (ADR-1085 D1, ADR-1096)", async () => {
  await withProject(async ({ folder }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { story } = await planned(agent);
      let plan = await agent.call("show_plan");
      assert.equal(plan.isError, false, plan.text);
      let lines = plan.text.split("\n");
      assert.match(lines[0]!, /no anchor yet/, plan.text);
      assert.ok(!plan.text.includes("audience"), plan.text);
      assert.match(lines.find((line) => line.includes(story))!, /\(story_[0-9a-f]+\): [^;]+$/, "a story's line ends at its health");

      await agent.call("edit_plan", { id: "project-anchor", what: "a shop builder" });
      plan = await agent.call("show_plan");
      lines = plan.text.split("\n");
      assert.equal(lines[0], "Anchor (project-anchor): a shop builder, for (who it is for, not yet said)");
      assert.equal(lines[1], "Plan health (it fails nothing): the anchor does not yet say who it is for.");

      await agent.call("edit_plan", { id: "project-anchor", audience: "small shops and their customers" });
      plan = await agent.call("show_plan");
      lines = plan.text.split("\n");
      assert.equal(lines[0], "Anchor (project-anchor): a shop builder, for small shops and their customers");
      assert.ok(!plan.text.includes("Plan health"), "nothing unsaid, nothing said about it");
    });
  });
});

test("9.18 apply_pending applies an open increment's pending plan changes under a merged pull request's mark, and refuses one that has not merged, applying nothing", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("lane"), async (agent) => {
      const { arc, capability } = await planned(agent);
      const increment = await workRecords(library).addIncrement({ arc, title: "Sign-up form", objective: "Describe it", body: "Red then green" });
      await workRecords(library).advanceIncrement(increment.id, "active");
      await workRecords(library).pendChange(increment.id, { record: capability, fields: { description: "Where they type it" } });
      writeFileSync(path.join(folder, "pr"), "const number = Number(process.argv[3]);\nprocess.stdout.write(JSON.stringify({ number, isCrossRepository: false, ...(number === 151 ? { state: 'MERGED', mergedAt: '2026-10-31T12:00:00Z' } : { state: 'OPEN', mergedAt: null }) }));\n");
      await withTempDir(async (ghFolder) => {
        const gh = path.join(ghFolder, process.platform === "win32" ? "gh.exe" : "gh");
        if (process.platform === "win32") copyFileSync(process.execPath, gh);
        else symlinkSync(process.execPath, gh);
        const PATH = process.env.PATH;
        process.env.PATH = [ghFolder, PATH ?? ""].join(path.delimiter);
        try {
          const refused = await agent.call("apply_pending", { increment: increment.id, pr: "#152" });
          assert.equal(refused.isError, true);
          assert.match(refused.text, /#152 has not merged/);
          assert.equal(((await library.get(increment.id))?.fields as { pending?: unknown[] }).pending?.length, 1, "nothing applied");

          const applied = await agent.call("apply_pending", { increment: increment.id, pr: "#151" });
          assert.equal(applied.isError, false, applied.text);
          assert.match(applied.text, new RegExp(`Applied 1 of increment ${increment.id}'s pending plan changes at the merge of PR #151: ${capability}`));
          assert.equal(((await library.get(capability))?.fields as { description?: string }).description, "Where they type it");
        } finally {
          process.env.PATH = PATH;
        }
      });
    });
  });
});

test("9.31 · plan_contract given an open increment adds a contract it writes live to that increment's links, so selecting its arc rings the contract's gate; one that waits with its link on an increment is listed there instead, and the answer says so; an id that is not an open increment is refused before any write", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/reading-link");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability: form } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: form }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Link reads the form", objective: "Fix it", body: "Red then green", links: [story] }));

      const planned31 = await agent.call("plan_contract", { edge, increment, title: "The link reads the form's checked address" });
      assert.notEqual(planned31.isError, true, planned31.text);
      const contract = idOf(planned31);
      const { status, links } = (await library.get(increment))!.fields as { status: string; links?: string[] };
      assert.deepEqual(links, [story, contract], "the contract joins the increment's links, beside what it already cited");
      assert.notEqual(status, "closed");
      assert.match(planned31.text, new RegExp(`${increment}.*ring`), planned31.text);

      const before = (await library.projectTree()).stories[0]!.edges?.[0]?.contracts.length;
      for (const wrong of [story, "increment_000000000000"]) {
        const refused = await agent.call("plan_contract", { capability: form, increment: wrong, title: "Belongs to no increment" });
        assert.equal(refused.isError, true, wrong);
        assert.match(refused.text, /not an open increment|No library this folder reads holds increment/, refused.text);
      }
      await agent.call("close_increment", { increment, disposition: "withdrawn", note: "replaced" });
      const closed = await agent.call("plan_contract", { edge, increment, title: "Too late" });
      assert.equal(closed.isError, true, "a closed increment rings no gate");
      const tree = await library.projectTree();
      assert.equal(tree.stories[0]!.edges?.[0]?.contracts.length, before, "nothing was written on a refusal");
      assert.deepEqual(tree.stories[0]!.capabilities.find(({ id }) => id === form)?.contracts, [], "nothing was written on a refusal");

      const welcome = idOf(await agent.call("plan_capability", { story, title: "Welcome email", ...FOUNDED }));
      const holding = idOf(await agent.call("park_increment", { arc, title: "Welcome reads the form", objective: "Read it", body: "Red then green" }));
      const cited = idOf(await agent.call("park_increment", { arc, title: "Check the welcome", objective: "Check it", body: "Red then green", links: [story] }));
      assert.equal((await agent.call("claim", { increment: holding, reason: "driving the welcome" })).isError, false);
      const waits = idOf(await agent.call("plan_edge", { from: welcome, to: form }));
      const held = await agent.call("plan_contract", { edge: waits, increment: cited, title: "Welcome reads the checked address" });
      assert.equal(held.isError, false, held.text);
      assert.match(held.text, /wait/i, held.text);
      assert.ok(held.text.includes(holding), held.text);
      assert.doesNotMatch(held.text, /links, so selecting/, held.text);
      assert.deepEqual(((await library.get(cited))?.fields as { links?: string[] }).links, [story], "the waiting contract is not added to the increment's links");
      const listed = ((await library.get(holding))?.fields as { pending?: { record: string }[] }).pending ?? [];
      assert.deepEqual(listed.map(({ record }) => record), [waits, idOf(held)], "it is listed with its link on the increment that holds it");
      assert.equal(await library.get(idOf(held)), null);
    });
  });
});

test("9.32 · edit_plan moving a contract to another capability says the number it takes, and from which when it had one, and that its tests' titles take the new number; held, it names the number the change will apply", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/context-service");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const arc = idOf(await agent.call("plan_arc", { title: "Launch v1", intent: "Ship it", end_state: "It serves", stories: [story] }));
      const retrieval = idOf(await agent.call("plan_capability", { story, title: "Retrieval", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "Context API", ...FOUNDED }));
      const src = path.join(folder, "packages/context-service/src");
      mkdirSync(src, { recursive: true });
      writeFileSync(path.join(folder, "packages/context-service/package.json"), JSON.stringify({ name: "context-service" }));
      writeFileSync(path.join(src, "retrieval.test.js"), 'import { test } from "node:test";\ntest("1.1 finds a matter\'s documents", () => {});\n');
      const ranked = idOf(await agent.call("plan_contract", { capability: api, title: "Ranks by recency" }));
      const cited = idOf(await agent.call("plan_contract", { capability: api, title: "Cites its sources" }));
      const notes = idOf(await agent.call("plan_capability", { story, title: "Notes", ...FOUNDED }));
      await library.editCapability(notes, { title: "Notes" });
      const logs = idOf(await agent.call("plan_contract", { capability: notes, title: "Logs each read" }));
      const counts = idOf(await agent.call("plan_contract", { capability: notes, title: "Counts each read" }));
      const titleOf = async (id: string) => ((await library.get(id))?.fields as { title: string }).title;
      assert.deepEqual([await titleOf(logs), await titleOf(counts)], ["Logs each read", "Counts each read"], "planned on a capability with no number, they have none");

      const moved = await agent.call("edit_plan", { id: ranked, capability: retrieval });
      assert.equal(moved.isError, false, moved.text);
      assert.match(moved.text, /Corrected contract "1\.2 · Ranks by recency"/, "past the Retrieval's numbered test");
      assert.match(moved.text, /Renumbered 2\.1 to 1\.2: rename its tests' titles to 1\.2/, moved.text);
      assert.doesNotMatch((await agent.call("edit_plan", { id: ranked, description: "Newest first" })).text, /Renumbered/, "an edit that moves nothing says nothing of a number");

      const increment = idOf(await agent.call("park_increment", { arc, title: "Citations move", objective: "Move them", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "moving citations" })).isError, false);
      const held = await agent.call("edit_plan", { id: cited, capability: retrieval });
      assert.match(held.text, new RegExp(`pending on increment ${increment}`), held.text);
      assert.match(held.text, /Its number 2\.2 becomes 1\.3 when the change applies: rename its tests' titles to 1\.3/, held.text);
      assert.equal(await titleOf(cited), "2.2 · Cites its sources", "the live contract is left alone until it applies");

      writeFileSync(path.join(src, "reads.test.js"), 'import { test } from "node:test";\ntest("1.5 logs each read", () => {});\n');
      const heldUnnumbered = await agent.call("edit_plan", { id: logs, capability: retrieval });
      assert.equal(heldUnnumbered.isError, false, heldUnnumbered.text);
      assert.match(heldUnnumbered.text, new RegExp(`pending on increment ${increment}`), heldUnnumbered.text);
      assert.match(heldUnnumbered.text, /takes (number )?1\.6\b.*tests' titles/, heldUnnumbered.text);
      assert.doesNotMatch(heldUnnumbered.text, /Its number|Renumbered/, "it had no number to change from");
      assert.equal(await titleOf(logs), "Logs each read");

      const liveUnnumbered = await agent.call("edit_plan", { id: counts, capability: retrieval, live: true });
      assert.equal(liveUnnumbered.isError, false, liveUnnumbered.text);
      assert.equal(await titleOf(counts), "1.7 · Counts each read", "past the tests and the number pending");
      assert.match(liveUnnumbered.text, /takes (number )?1\.7\b.*tests' titles/, liveUnnumbered.text);
      assert.doesNotMatch(liveUnnumbered.text, /Its number|Renumbered/, "it had no number to change from");
    });
  });
});

test("9.34 · plan_edge on a link the story already has answers with that edge by title, not a refusal", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const identity = idOf(await agent.call("plan_capability", { story, title: "Caller identity", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "HTTP API", depends_on: [identity], ...FOUNDED }));
      const existing = (await library.projectTree()).stories[0]!.edges![0]!.id;

      const again = await agent.call("plan_edge", { from: api, to: identity, description: "Asks who is calling" });
      assert.notEqual(again.isError, true, again.text);
      assert.equal(again.data.id, existing, "the link the story has is the edge");
      assert.match(again.text, new RegExp(`"2 · HTTP API" already depends on "1 · Caller identity" through edge ${existing}.*plan_contract and edge ${existing}`), again.text);
      const edges = (await library.projectTree()).stories[0]!.edges!;
      assert.deepEqual(edges.map(({ id, description }) => ({ id, description })), [{ id: existing, description: "Asks who is calling" }], "no second edge, and the description is written on the one there is");
    });
  });
});

test("9.59 · under an increment's claim on a branch, plan_edge's new description of a link planned before that increment waits on the increment, leaving the live link unchanged, and the answer says it is pending there; with no description nothing waits or is written", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/address-form");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability: form } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: form, description: "Reads the typed address" }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Address form", objective: "Check it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the address form" })).isError, false);
      const live = await library.get(edge);
      const pendingOf = async () => (((await library.get(increment))?.fields as { pending?: { record: string; after?: unknown }[] }).pending ?? []).map(({ record, after }) => [record, after]);

      const again = await agent.call("plan_edge", { from: link, to: form, description: "Reads the checked address" });
      assert.equal(again.isError, false, again.text);
      assert.deepEqual(await library.get(edge), live, "the live link is left alone");
      assert.deepEqual(await pendingOf(), [[edge, { description: "Reads the checked address" }]]);
      assert.equal(again.data.id, edge);
      assert.match(again.text, new RegExp(`"2 · Confirmation link" already depends on "1 · Email form" through edge ${edge}\\b`), again.text);
      assert.match(again.text, new RegExp(`pending on increment ${increment}; the live plan is unchanged`), again.text);
      assert.doesNotMatch(again.text, /now its description|is live now/, again.text);

      const bare = await agent.call("plan_edge", { from: link, to: form });
      assert.equal(bare.isError, false, bare.text);
      assert.doesNotMatch(bare.text, /pending|is live now/, bare.text);
      assert.deepEqual(await library.get(edge), live);
      assert.deepEqual(await pendingOf(), [[edge, { description: "Reads the checked address" }]]);
    });
  });
});

test("9.59 · under an increment's claim on a branch holding a link's retirement as pending, plan_edge's new description of that link is refused, with the live link unchanged and the pending retirement as it was", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/address-form");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability: form } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: form, description: "Reads the typed address" }));
      const increment = idOf(await agent.call("park_increment", { arc, title: "Address form", objective: "Check it", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the address form" })).isError, false);
      const retired = await agent.call("retire_from_plan", { id: edge, reason: "the link reads the form some other way" });
      assert.equal(retired.isError, false, retired.text);
      const live = await library.get(edge);
      const held = await library.get(increment);

      const again = await agent.call("plan_edge", { from: link, to: form, description: "Reads the checked address" });
      assert.deepEqual(await library.get(edge), live, "the live link is left alone");
      assert.equal(again.isError, true, again.text);
      assert.match(again.text, /pending retirement/, again.text);
      assert.deepEqual(await library.get(increment), held);
    });
  });
});

test("9.60 · plan_edge's new description of a link the story already has is written on the live link and the answer says it is live, both holding no increment and, under a claim on a branch, on a link that increment planned", async () => {
  await withProject(async ({ folder, library }) => {
    git(folder, "init", "-b", "claude/address-form");
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc, story, capability: form } = await planned(agent);
      const link = idOf(await agent.call("plan_capability", { story, title: "Confirmation link", ...FOUNDED }));
      const edge = idOf(await agent.call("plan_edge", { from: link, to: form, description: "Reads the typed address" }));
      const described = async (id: string) => ((await library.get(id))?.fields as { description?: string }).description;
      const redescribed = async (from: string, id: string, description: string) => {
        const answer = await agent.call("plan_edge", { from, to: form, description });
        assert.equal(answer.isError, false, answer.text);
        assert.equal(await described(id), description);
        assert.equal(answer.data.id, id);
        assert.match(answer.text, new RegExp(`already depends on "1 · Email form" through edge ${id}\\b`), answer.text);
        assert.match(answer.text, /description is live now/, answer.text);
        assert.doesNotMatch(answer.text, /pending/, answer.text);
      };

      await redescribed(link, edge, "Reads the checked address");

      const increment = idOf(await agent.call("park_increment", { arc, title: "Welcome", objective: "Greet them", body: "Red then green" }));
      assert.equal((await agent.call("claim", { increment, reason: "driving the welcome" })).isError, false);
      const thanks = idOf(await agent.call("plan_capability", { story, title: "Thank you", ...FOUNDED }));
      const planned60 = idOf(await agent.call("plan_edge", { from: thanks, to: form }));
      await redescribed(thanks, planned60, "Greets the address the form took");
      assert.deepEqual(((await library.get(increment))?.fields as { pending?: unknown[] }).pending ?? [], [], "nothing waits on the increment");
    });
  });
});

test("9.35 · edit_plan moving a contract says where it now sits and which test title proves it there", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const identity = idOf(await agent.call("plan_capability", { story, title: "Caller identity", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "HTTP API", depends_on: [identity], ...FOUNDED }));
      const edge = (await library.projectTree()).stories[0]!.edges![0]!.id;
      const unknown = idOf(await agent.call("plan_contract", { capability: identity, title: "Unknown user gets no content" }));

      const onEdge = await agent.call("edit_plan", { id: unknown, edge });
      assert.equal(onEdge.isError, false, onEdge.text);
      assert.match(onEdge.text, new RegExp(`Corrected contract "1\\.1 · Unknown user gets no content" \\(${unknown}\\): now on edge "2 · HTTP API" → "1 · Caller identity" \\(${edge}\\)\\. A test titled "1\\.1 · …", or named in proved_by, still proves it there under \`storytree health local\`\\.`), onEdge.text);
      assert.match(onEdge.text, /Its number 1\.1 is "1 · Caller identity"'s, not the link's: the link's own contracts take "2 · HTTP API"'s numbers, so retitle it with edit_plan if you want one of those\./, onEdge.text);

      const own = idOf(await agent.call("plan_contract", { capability: api, title: "Answers in JSON" }));
      const ownOnEdge = await agent.call("edit_plan", { id: own, edge });
      assert.match(ownOnEdge.text, new RegExp(`: now on edge "2 · HTTP API" → "1 · Caller identity" \\(${edge}\\)\\. A test titled "2\\.1 · …", or named in proved_by, still proves it there under \`storytree health local\`\\.`), ownOnEdge.text);
      assert.doesNotMatch(ownOnEdge.text, /Its number/, "a number that is the link's own is said to be fine by saying nothing of it");

      const back = await agent.call("edit_plan", { id: unknown, capability: api });
      assert.match(back.text, /now on capability "2 · HTTP API"/, back.text);
      assert.match(back.text, /A test titled "2\.\d+ · …", or named in proved_by, proves it there/, back.text);
    });
  });
});

test("9.37 · edit_plan moving a contract onto a link that leaves its part with no live contracts of its own names that part and says to plan its own behaviour contract or leave it bare knowingly; a move that leaves it contracts says nothing of it", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const story = idOf(await agent.call("plan_story", { title: "Context service", ...FOUNDED }));
      const identity = idOf(await agent.call("plan_capability", { story, title: "Caller identity", ...FOUNDED }));
      const api = idOf(await agent.call("plan_capability", { story, title: "HTTP API", depends_on: [identity], ...FOUNDED }));
      const edge = (await library.projectTree()).stories[0]!.edges![0]!.id;
      const unknown = idOf(await agent.call("plan_contract", { capability: identity, title: "Unknown user gets no content" }));
      const known = idOf(await agent.call("plan_contract", { capability: identity, title: "Known user gets their content" }));
      const bare = /now has no contracts of its own/;

      const kept = await agent.call("edit_plan", { id: unknown, edge });
      assert.equal(kept.isError, false, kept.text);
      assert.doesNotMatch(kept.text, bare, "a part left a contract of its own is said nothing of");
      const left = await agent.call("edit_plan", { id: known, edge });
      assert.match(left.text, new RegExp(`if you want one of those\\. "1 · Caller identity" \\(${identity}\\) now has no contracts of its own: plan its own behaviour contract \\(plan_contract\\), or leave it bare knowingly\\.$`), left.text);
      assert.doesNotMatch((await agent.call("edit_plan", { id: known, capability: api })).text, bare, "only a move onto a link says it");
    });
  });
});

test("6.108 a tool that writes a library takes project, arc or increment, at least one: naming none is refused saying what to pass, and the write lands in the library named, an arc's own found across the folder's factory's circle, while a project outside it is refused (ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const [productName, outsideName] = [uniqueProjectName(), uniqueProjectName()];
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      await storytree.openProject(outsideName);
      const theirArc = (await workRecords(product).createArc({ title: "Ricky's site goes live", intent: "Ship it", endState: "It is live" })).id;
      await withAgent(folder, claudeCode("writer", { extensions: [librarianTools()] }), async (agent) => {
        const schema = (tool: string) => agent.inputSchema(tool).then((one) => Object.keys((one.properties ?? {}) as object));
        for (const tool of ["plan_arc", "park_increment", "write_note", "raise_question"]) {
          const keys = await schema(tool);
          assert.deepEqual(["arc", "increment", "project"].filter((key) => !keys.includes(key)), [], `${tool} takes where it writes`);
        }
        assert.equal((await schema("show_plan")).includes("arc"), false, "a read takes no place to write");

        const arcAsked = { title: "Launch", intent: "Ship the site", end_state: "It is live" };
        const unnamed = await agent.callExactly("plan_arc", arcAsked);
        assert.equal(unnamed.isError, true);
        assert.match(unnamed.text, new RegExp(`names where it goes.*give project.*this folder's is "${project}".*arc or the increment`));
        const others = {
          link: { from: "principle_000000000000", to: "decision_000000000000" },
          supersede: { olds: ["decision_000000000000"], successor: "decision_111111111111" },
          correct: { id: "decision_000000000000", fields: { title: "Better" } },
          annotate: { target: "decision_000000000000", by: "decision_111111111111", note: "narrowed" },
          retire: { id: "principle_000000000000", reason: "finished" },
          graduate: { memory: "memory.md", kind: "principle", fields: {} },
          pin: { on: "capability_000000000000", icon: "cache", label: "A cache", evidence: "cache.ts:1" },
          retire_pin: { id: "pin_000000000000", reason: "stale" },
          report: { contract: "contract_000000000000", result: "red" },
        };
        for (const [tool, args] of Object.entries(others)) {
          const refused = await agent.callExactly(tool, args);
          assert.equal(refused.isError, true, tool);
          assert.match(refused.text, /names where it goes/, `${tool}: ${refused.text}`);
        }
        const note = await agent.callExactly("write_note", { kind: "decision", title: "Email first", text: "Signing up by email" });
        assert.equal(note.isError, true, "a declared verb that writes is refused the same");
        assert.match(note.text, /names where it goes/);

        const own = idOf(await agent.callExactly("plan_arc", { ...arcAsked, project }));
        assert.equal((await library.get(own))?.type, "arc", "naming the folder's own project writes there");
        const theirs = idOf(await agent.callExactly("plan_arc", { ...arcAsked, title: "Their launch", project: productName }));
        assert.equal((await product.get(theirs))?.type, "arc", "naming a project its factory builds writes in its library");
        assert.equal(await library.get(theirs), null);
        const onTheirs = idOf(await agent.callExactly("park_increment", { arc: theirArc, title: "Home page", objective: "Build it", body: "Red then green" }));
        assert.equal((await product.get(onTheirs))?.type, "increment", "an arc carries its project: the tool's own arc input names the place");
        const closed = await agent.callExactly("close_increment", { increment: onTheirs, disposition: "withdrawn", note: "not needed" });
        assert.equal(closed.isError, false, closed.text);

        const outside = await agent.callExactly("plan_arc", { ...arcAsked, project: outsideName });
        assert.equal(outside.isError, true);
        assert.match(outside.text, new RegExp(outsideName));
        const mismatched = await agent.callExactly("park_increment", { arc: theirArc, project, title: "Elsewhere", objective: "Build it", body: "Red then green" });
        assert.equal(mismatched.isError, true);
        assert.match(mismatched.text, new RegExp(`Project "${project}" holds no arc ${theirArc}`));
        const unknown = await agent.callExactly("set_wait", { waiter: "increment_000000000000", increment: "increment_000000000000", for: "owner", note: "sign in", why: "unblocks it" });
        assert.equal(unknown.isError, true);
        assert.match(unknown.text, /No library this folder reads holds increment increment_000000000000/);
      });
      const called = await log.lines(project, { kinds: ["tool-called"], omit: ["transcript"] });
      assert.ok(called.some((line) => line.kind === "tool-called" && line.tool === "park_increment"), "the folder's project still records the session's calls");
    } finally {
      await storytree.close();
      await dropTestProjects([productName, outsideName]);
    }
  });
});

test("9.48 · Given another live session claims a capability, when plan_contract, edit_plan or retire_from_plan writes a contract on it, then the tool is refused naming the holder's session and the capability, and nothing is written", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (holder) => {
      const { capability } = await planned(holder);
      const kept = idOf(await holder.call("plan_contract", { capability, title: "Accepts a valid address" }));
      assert.equal((await holder.call("claim", { capability, reason: "rewording the form's contracts" })).isError, false);
      const contracts = async (): Promise<string[]> => (await library.list("contract")).map(({ id }) => id).sort();
      const keptHistory = await library.history({ id: kept });

      await withAgent(folder, claudeCode("claude-2"), async (other) => {
        for (const [tool, input] of [
          ["plan_contract", { capability, title: "Rejects a blank address" }],
          ["edit_plan", { id: kept, title: "Accepts any address" }],
          ["retire_from_plan", { id: kept, reason: "overtaken" }],
        ] as const) {
          const refused = await other.call(tool, input);
          assert.equal(refused.isError, true, `${tool} by another session is refused: ${refused.text}`);
          assert.ok(refused.text.includes("claude-1") && refused.text.includes(capability), `${tool}'s refusal names the holder and the capability: ${refused.text}`);
        }
      });
      assert.deepEqual(await contracts(), [kept], "no contract was planned");
      assert.deepEqual(await library.history({ id: kept }), keptHistory, "the contract was neither edited nor retired");

      const own = idOf(await holder.call("plan_contract", { capability, title: "Rejects a blank address" }));
      assert.deepEqual(await contracts(), [kept, own].sort(), "the holder's own contract is planned");
    });
  });
});

test("9.48 · Given another live session claims a capability in another project's library, when plan_contract, edit_plan or retire_from_plan with project <another> writes a contract on it, called from a folder whose project is not that one, then the tool is refused naming the holder's session and the capability, and nothing is written (ADR-1348 D3)", async () => {
  await withProject(async ({ folder, project, library, log }) => {
    const productName = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      const product = await storytree.openProject(productName);
      await product.recordFactory(project);
      const story = await product.addStory({ title: "Sign up" });
      const capability = (await product.addCapability({ story: story.id, title: "Email form" })).id;
      const kept = (await product.addContract({ capability, title: "Accepts a valid address" })).id;
      assert.equal((await claim({ log, library: product, project: productName, session: "claude-1", harness: "claude-code" }, capability, "rewording the form's contracts")).ok, true);
      const contracts = async (): Promise<string[]> => (await product.list("contract")).map(({ id }) => id).sort();
      const keptHistory = await product.history({ id: kept });

      await withAgent(folder, claudeCode("claude-2"), async (other) => {
        for (const [tool, input] of [
          ["plan_contract", { capability, title: "Rejects a blank address", project: productName }],
          ["edit_plan", { id: kept, title: "Accepts any address", project: productName }],
          ["retire_from_plan", { id: kept, reason: "overtaken", project: productName }],
        ] as const) {
          const refused = await other.call(tool, input);
          assert.equal(refused.isError, true, `${tool} by another session is refused: ${refused.text}`);
          assert.match(refused.text, new RegExp(`is on capability ${capability}, and live session claude-1 holds it`), `${tool}: ${refused.text}`);
        }
      });
      assert.deepEqual(await contracts(), [kept], "no contract was planned");
      assert.deepEqual(await product.history({ id: kept }), keptHistory, "the contract was neither edited nor retired");
    } finally {
      await storytree.close();
      await dropTestProjects([productName]);
    }
  });
});
