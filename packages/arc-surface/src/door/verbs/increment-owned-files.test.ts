import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test, type TestContext } from "node:test";

import { connect, type Library } from "@storytree/library";
import { VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

import { stubSessions } from "./testing/sessions.js";
import { ARC_FAMILIES, type ArcVerbContext } from "./index.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const incrementNew = ARC_FAMILIES.find((family) => family.name === "arc")!.families!.find((family) => family.name === "increment")!.verbs.find((one) => "name" in one.command && one.command.name === "new") as Verb<VerbInputs, ArcVerbContext>;

async function storytreesOwn(t: TestContext): Promise<Library> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const server = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await server.openProject(project);
  t.after(async () => {
    try {
      await server.dropProject(project);
    } finally {
      await server.close();
    }
  });
  return new Proxy(library, {
    get(target, key) {
      if (key === "name") return "storytree";
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

test("3.118 · arc increment new in storytree's own project with no capabilities, --none-needed given or not, is refused with nothing written when the title, objective or body names an owned file or an unresolved plugin file, naming the file and the capability ids; naming no such file, or listing a capability, queues", async (t) => {
  const library = await storytreesOwn(t);
  const shop = await library.addStory({ title: "Shop" });
  const cart = await library.addCapability({ story: shop.id, title: "1 · Cart" });
  const till = await library.addCapability({ story: shop.id, title: "2 · Till" });
  const voice = await library.importPluginPlan("voice", { story: { title: "Voice" }, capabilities: [{ title: "1 · The address", contracts: [] }, { title: "2 · Speech", contracts: [] }] });
  const voiceCapabilities = (await library.projectTree()).stories.find(({ id }) => id === voice.story)!.capabilities.map(({ id }) => id);
  assert.equal(voiceCapabilities.length, 2);
  const arc = await workRecords(library).createArc({ title: "Prices", intent: "Round prices", endState: "Prices are whole" });
  const owned = "packages/shop/src/cart.ts";
  const plugins = "plugins/voice/src/listen.ts";
  const places: Readonly<Record<string, { story: { id: string; title: string }; capability?: string }>> = {
    [owned]: { story: { id: shop.id, title: "Shop" }, capability: cart.id },
    [plugins]: { story: { id: voice.story, title: "Voice" } },
  };
  const context: ArcVerbContext & { placeFiles(paths: readonly string[]): Promise<{ file: string; path: string; story?: { id: string; title: string }; capability?: string }[]> } = {
    library,
    sessions: stubSessions(),
    project: "storytree",
    session: "person:test",
    folder: "/work",
    writer: { actor: "person:test" },
    placeFiles: async (paths) => paths.map((file) => ({ file, path: file, ...places[file] })),
  };
  const queue = (given: Record<string, string>) => incrementNew.act({ arc: arc.id, title: "Round prices", objective: "Round them", body: "Read the records", ...given } as never, context, WORDS);

  const before = await library.history();
  const cases: [Record<string, string>, string[]][] = [
    [{ body: `Change ${owned}`, "none-needed": "Only a decision record changes" }, [owned, cart.id]],
    [{ objective: `Round in ${owned}` }, [owned, cart.id]],
    [{ title: `Round in ${owned}`, capabilities: "none" }, [owned, cart.id]],
    [{ body: `Change ${plugins}`, "none-needed": "Voice only" }, [plugins, ...voiceCapabilities]],
  ];
  for (const [given, named] of cases) {
    await assert.rejects(queue(given), (error: unknown) => {
      assert.ok(error instanceof VerbRefusal, String(error));
      for (const one of named) assert.ok(error.message.includes(one), `names ${one}: ${error.message}`);
      return true;
    });
  }
  assert.deepEqual(await library.history(), before, "nothing was written");

  const kept = async ({ text }: { text: string }) => {
    const id = /^Queued increment (increment_[0-9a-f]+) on arc_/.exec(text)?.[1];
    assert.ok(id !== undefined, text);
    const fields = (await library.get(id))?.fields as { arc?: string; title?: string; status?: string; capabilities?: string[] } | undefined;
    return [fields?.arc, fields?.title, fields?.status, fields?.capabilities ?? []];
  };
  assert.deepEqual(await kept(await queue({ "none-needed": "Only a decision record changes" })), [arc.id, "Round prices", "proposal", []]);
  assert.deepEqual(await kept(await queue({ title: "Total", body: `Change ${owned}`, capabilities: till.id })), [arc.id, "Total", "proposal", [till.id]]);
});

test("3.119 · arc increment new asks for the files its text names to be placed from the top of the checkout", async (t) => {
  const library = await storytreesOwn(t);
  const arc = await workRecords(library).createArc({ title: "Prices", intent: "Round prices", endState: "Prices are whole" });
  const asked: unknown[] = [];
  const context: ArcVerbContext & { placeFiles(paths: readonly string[], options?: { from: "top" }): Promise<{ file: string; path: string }[]> } = {
    library,
    sessions: stubSessions(),
    project: "storytree",
    session: "person:test",
    folder: "/work",
    writer: { actor: "person:test" },
    placeFiles: async (paths: readonly string[], options?: { from: "top" }) => {
      asked.push({ paths, options });
      return paths.map((file) => ({ file, path: file }));
    },
  };

  await incrementNew.act({ arc: arc.id, title: "Round prices", objective: "Round them", body: "Change packages/shop/src/cart.ts" } as never, context, WORDS);

  assert.deepEqual(asked, [{ paths: ["packages/shop/src/cart.ts"], options: { from: "top" } }]);
});
