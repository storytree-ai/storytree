import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import pg from "pg";
import { connect, type Library } from "@storytree/library";
import { claudeCode, idOf, withAgent } from "../testing/agent.js";
import { git, withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, projectDatabase, testServerUrl, uniqueProjectName, withStorytreeProject } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { planned, withProject } from "../testing/tool-world.js";

test("10.74 · park_increment through storytree's own isolated project refuses omitted and empty open predictions with a message naming capabilities, none_needed and --none-needed, while a listed prediction, explicit none and born-closed recording are accepted", async () => {
  await withStorytreeProject(() => withTempDir(async (dir) => {
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project: "storytree" })}\n`);
    await approveCheckout(folder, "storytree");
    let arc = "";
    let capability = "";
    const founding = await connect({ url: testServerUrl() });
    try {
      const library = await founding.openProject("storytree");
      arc = (await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" })).id;
      const story = await library.addStory({ title: "Sign up" });
      capability = (await library.addCapability({ story: story.id, title: "Email form" })).id;
    } finally {
      await founding.close();
    }
    await withAgent(folder, claudeCode("prediction-caller"), async (agent) => {
      const base = { arc, title: "Study", objective: "Study", body: "Read the records" };
      for (const capabilities of [undefined, []]) {
        const refused = await agent.call("park_increment", { ...base, ...(capabilities === undefined ? {} : { capabilities }) });
        assert.equal(refused.isError, true, refused.text);
        for (const named of ["capabilities", "none_needed", "--none-needed"]) assert.ok(refused.text.includes(named), refused.text);
      }
      const listed = await agent.call("park_increment", { ...base, title: "Listed", capabilities: [capability] });
      assert.equal(listed.isError, false, listed.text);
      const explicit = await agent.call("park_increment", { ...base, none_needed: "Library research only" });
      assert.equal(explicit.isError, false, explicit.text);
      const bornClosed = await agent.call("park_increment", { ...base, title: "Born closed", outcome: { note: "Recorded after the fact", disposition: "landed" } });
      assert.equal(bornClosed.isError, false, bornClosed.text);
    });
  }));
});

test("10.75 · park_increment accepts none_needed and edit_plan accepts the same field, storing and replacing the increment's camel-case noneNeeded reason through the MCP front doors", async () => {
  await withProject(async ({ folder, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const parked = await agent.call("park_increment", { arc, title: "Library study", objective: "Study", body: "Read the records", none_needed: "Library research only" });
      assert.equal(parked.isError, false, parked.text);
      const id = idOf(parked);
      const reasonOf = async () => ((await library.get(id))?.fields as { noneNeeded?: string }).noneNeeded;
      assert.equal(await reasonOf(), "Library research only");

      const edited = await agent.call("edit_plan", { id, none_needed: "Only a decision record changes" });
      assert.equal(edited.isError, false, edited.text);
      assert.equal(await reasonOf(), "Only a decision record changes");
    });
  });
});

test("10.75 · edit_plan with none_needed \"none\" clears an increment's existing noneNeeded reason through the MCP front door", async () => {
  await withProject(async ({ folder, project, library }) => {
    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      const { arc } = await planned(agent);
      const work = await workRecords(library).addIncrement({ arc, title: "Library study", objective: "Study", body: "Read the records" });
      const url = new URL(testServerUrl());
      url.pathname = `/${projectDatabase(project)}`;
      const client = new pg.Client({ connectionString: url.href });
      client.on("error", () => undefined);
      await client.connect();
      try {
        await client.query("UPDATE record SET fields = fields || $2::jsonb WHERE id = $1", [work.id, JSON.stringify({ noneNeeded: "Library research only" })]);
      } finally {
        await client.end();
      }
      const reasonOf = async () => ((await library.get(work.id))?.fields as { noneNeeded?: string }).noneNeeded;
      assert.equal(await reasonOf(), "Library research only");

      const cleared = await agent.call("edit_plan", { id: work.id, none_needed: "none" });

      assert.equal(cleared.isError, false, cleared.text);
      assert.equal(await reasonOf(), undefined);
    });
  });
});

test("10.87 · queue_increment and park_increment refuse open work in storytree's own project with no capabilities, none_needed given or not, when the title, objective or body names an owned file or an unresolved plugin file, naming the file and the capability ids, with nothing queued; work naming no such file, listing a capability or born closed still queues", async () => {
  await withStorytreeProject(() => withTempDir(async (dir) => {
    const folder = path.join(dir, "site");
    const source = path.join(folder, "packages", "sign-up", "src");
    mkdirSync(source, { recursive: true });
    writeFileSync(path.join(source, "capability.json"), JSON.stringify({ capability: "1 · Email form" }));
    writeFileSync(path.join(source, "form.ts"), "export const form = true;\n");
    writeMarker(folder, `${JSON.stringify({ project: "storytree" })}\n`);
    await approveCheckout(folder, "storytree");
    const founding = await connect({ url: testServerUrl() });
    try {
      const library = await founding.openProject("storytree");
      const arc = (await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" })).id;
      const story = await library.addStory({ title: "Sign up" });
      const form = (await library.addCapability({ story: story.id, title: "1 · Email form" })).id;
      const later = (await library.addCapability({ story: story.id, title: "2 · Welcome mail" })).id;
      const voice = await library.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [] }, { title: "2 · Speech", contracts: [] }] });
      const spoken = (await library.projectTree()).stories.find(({ id }) => id === voice.story)!.capabilities.map(({ id }) => id);
      assert.equal(spoken.length, 2);
      const owned = "packages/sign-up/src/form.ts";
      const unresolved = "plugins/voice/src/listen.ts";
      await withAgent(folder, claudeCode("owned-file-caller"), async (agent) => {
        const base = { arc, title: "Study", objective: "Study", body: "Read the records" };
        const before = await library.history();
        const cases: [string, Record<string, unknown>, string[]][] = [
          ["queue_increment", { body: `Change ${owned}:1`, none_needed: "Library research only" }, [owned, form]],
          ["park_increment", { objective: `Fix \`${owned}\``, capabilities: [], none_needed: "Library research only" }, [owned, form]],
          ["queue_increment", { title: `Fix ${owned}` }, [owned, form]],
          ["queue_increment", { body: `Change ${unresolved}`, none_needed: "Voice only" }, [unresolved, ...spoken]],
        ];
        for (const [tool, given, named] of cases) {
          const refused = await agent.call(tool, { ...base, ...given });
          assert.equal(refused.isError, true, refused.text);
          for (const one of named) assert.ok(refused.text.includes(one), `names ${one}: ${refused.text}`);
        }
        assert.deepEqual(await library.history(), before, "nothing was queued");

        const kept = async (answer: Parameters<typeof idOf>[0]) => {
          const fields = (await library.get(idOf(answer)))?.fields as { arc?: string; title?: string; status?: string; capabilities?: string[] } | undefined;
          return [fields?.arc, fields?.title, fields?.status, fields?.capabilities ?? []];
        };
        const unnamed = await agent.call("queue_increment", { ...base, none_needed: "Library research only" });
        assert.deepEqual(await kept(unnamed), [arc, "Study", "proposal", []], unnamed.text);
        const listed = await agent.call("queue_increment", { ...base, title: "Listed", body: `Change ${owned}`, capabilities: [later] });
        assert.deepEqual(await kept(listed), [arc, "Listed", "proposal", [later]], listed.text);
        const bornClosed = await agent.call("queue_increment", { ...base, title: "Born closed", body: `Changed ${owned}`, outcome: { note: "Recorded after the fact", disposition: "landed" } });
        assert.deepEqual(await kept(bornClosed), [arc, "Born closed", "closed", []], bornClosed.text);
      });
    } finally {
      await founding.close();
    }
  }));
});

async function storytreeCheckout(dir: string): Promise<string> {
  const folder = path.join(dir, "site");
  const source = path.join(folder, "packages", "sign-up", "src");
  mkdirSync(source, { recursive: true });
  git(folder, "init", "-q");
  writeFileSync(path.join(source, "capability.json"), JSON.stringify({ capability: "1 · Email form" }));
  writeFileSync(path.join(source, "form.ts"), "export const form = true;\n");
  writeMarker(folder, `${JSON.stringify({ project: "storytree" })}\n`);
  await approveCheckout(folder, "storytree");
  return folder;
}

async function ownedForm(library: Library): Promise<{ arc: string; form: string }> {
  const arc = (await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors join" })).id;
  const story = await library.addStory({ title: "Sign up" });
  const form = (await library.addCapability({ story: story.id, title: "1 · Email form" })).id;
  return { arc, form };
}

const OWNED = "packages/sign-up/src/form.ts";
const NAMING_OWNED = { title: "Study", objective: "Study", body: `Change ${OWNED}`, none_needed: "Library research only" };

test("10.88 · queue_increment from a subfolder of storytree's checkout refuses open work with no capabilities whose text names, by its path from the top, a file a capability owns, naming the file and the capability's id, with nothing queued", async () => {
  await withStorytreeProject(() => withTempDir(async (dir) => {
    const subfolder = path.join(await storytreeCheckout(dir), "docs", "notes");
    mkdirSync(subfolder, { recursive: true });
    const founding = await connect({ url: testServerUrl() });
    try {
      const library = await founding.openProject("storytree");
      const { arc, form } = await ownedForm(library);
      await withAgent(subfolder, claudeCode("subfolder-caller"), async (agent) => {
        const before = await library.history();
        const refused = await agent.call("queue_increment", { arc, ...NAMING_OWNED });
        assert.equal(refused.isError, true, refused.text);
        for (const one of [OWNED, form]) assert.ok(refused.text.includes(one), `names ${one}: ${refused.text}`);
        assert.deepEqual(await library.history(), before, "nothing was queued");
      });
    } finally {
      await founding.close();
    }
  }));
});

test("10.89 · queue_increment onto storytree from another project's checkout, with an approved storytree checkout registered for this computer, refuses open work with no capabilities whose text names, by its path from the top, a file a capability owns, naming the file and the capability's id, with nothing queued", async () => {
  await withStorytreeProject(() => withTempDir(async (dir) => {
    await storytreeCheckout(dir);
    const factory = uniqueProjectName();
    const elsewhere = path.join(dir, "factory");
    mkdirSync(elsewhere);
    git(elsewhere, "init", "-q");
    writeMarker(elsewhere, `${JSON.stringify({ project: factory })}\n`);
    await approveCheckout(elsewhere, factory);
    const founding = await connect({ url: testServerUrl() });
    try {
      await (await founding.openProject(factory)).markFactory();
      const library = await founding.openProject("storytree");
      await library.recordFactory(factory);
      const { arc, form } = await ownedForm(library);
      await withAgent(elsewhere, claudeCode("factory-caller"), async (agent) => {
        const before = await library.history();
        const refused = await agent.call("queue_increment", { arc, ...NAMING_OWNED });
        assert.equal(refused.isError, true, refused.text);
        for (const one of [OWNED, form]) assert.ok(refused.text.includes(one), `names ${one}: ${refused.text}`);
        assert.deepEqual(await library.history(), before, "nothing was queued");
      });
    } finally {
      try {
        await founding.close();
      } finally {
        await dropTestProjects([factory]);
      }
    }
  }));
});
