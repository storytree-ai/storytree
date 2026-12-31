import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { SchemaError } from "../../records/index.js";
import type { PluginPlan } from "./index.js";
import { BACKENDS, missingReference, type Library } from "./testing/work-model.js";
import { withLibrary } from "../../testing/with-library.js";

type Capability = PluginPlan["capabilities"][number];
type Contract = Capability["contracts"][number];

const capability = (title: string, contracts: (string | Contract)[], more: Partial<Capability> = {}): Capability => ({ title, ...more, contracts: contracts.map((contract) => (typeof contract === "string" ? { title: contract } : contract)) });
const planOf = (story: Partial<PluginPlan["story"]>, ...capabilities: Capability[]): PluginPlan => ({ story: { title: "Voice", ...story }, capabilities });
const change = (from: PluginPlan, to: PluginPlan) => ({ from, to });

function heldBy(versions: PluginPlan[], changes: { from: PluginPlan; to: PluginPlan }[]) {
  const capabilities = versions.flatMap((version) => version.capabilities);
  return {
    capabilities: [...new Set(capabilities.map(({ title }) => Number.parseInt(title, 10)))],
    contracts: [...new Set(capabilities.flatMap(({ contracts }) => contracts.map(({ title }) => title.split(" ")[0]!)))],
    versions,
    changes,
  };
}

async function idsOf({ work }: Library, story: string): Promise<(title: string) => string> {
  const tree = (await work.projectTree()).stories.find(({ id }) => id === story)!;
  const ids = new Map(tree.capabilities.flatMap((one) => [[one.title, one.id], ...one.contracts.map((contract) => [contract.title, contract.id])] as [string, string][]));
  return (title) => ids.get(title) ?? assert.fail(`nothing live is titled ${title}`);
}

async function titlesOf({ work }: Library, story: string): Promise<[string, string[]][]> {
  const tree = (await work.projectTree()).stories.find(({ id }) => id === story)!;
  return tree.capabilities.map((one): [string, string[]] => [one.title, one.contracts.map(({ title }) => title).sort()]).sort(([a], [b]) => a.localeCompare(b));
}

const stored = async ({ records }: Library, ids: string[]) => Promise.all(ids.map((id) => records.get(id)));
const sorted = (values: readonly string[] | undefined) => (values === undefined ? undefined : [...values].sort());

const WRONG_PATH = "1.1 · A wrong path is answered 404";
const WRONG_METHOD = "1.2 · A wrong method is answered 405";
const SLOW = "1.3 · A slow request is cut off";

for (const backend of BACKENDS) describe(backend.label, () => {
  test("4.72 importPluginPlan given a branch's changes adds, edits and retires only the touched records and fields; a missing, differing or dropped record or field the branch did not touch is answered apart and left as it was, on a re-import too", () => withLibrary(backend, async (library) => {
    const { work, records, transactions } = library;
    const listens = { description: "Where it listens." };
    const oldNotes = capability("4 · Old notes", ["4.1 · A note is kept"]);
    const landed = planOf(
      { description: "Talk to storytree" },
      capability("1 · The address", [WRONG_PATH, WRONG_METHOD, SLOW], listens),
      capability("2 · The read tools", ["2.1 · catch_up says what needs the owner", "2.2 · find searches the library"]),
      capability("3 · Speech", ["3.1 · It speaks"]),
      oldNotes,
    );
    const theirs = capability("2 · The read and write tools", ["2.1 · catch_up says what needs him", "2.3 · open reads one record"]);
    const writing = capability("5 · The write tools", ["5.1 · save_note keeps a note"]);
    const main = { description: "Talk to storytree by voice" };
    const slower = `${SLOW} after a minute`;
    const base = planOf(main, capability("1 · The address and its guards", [WRONG_PATH, WRONG_METHOD, slower], listens), theirs, oldNotes, writing);
    const branch = planOf(
      { ...main, text: "How it is reached." },
      capability("1 · The address and its guards", [`${WRONG_PATH} with its reason`, { title: slower, description: "A minute is enough." }, "1.4 · A wrong host is answered 421"], { description: "The port and path it listens on." }),
      theirs,
      writing,
      capability("6 · Notes", ["6.1 · A note is listed"]),
    );
    const { story } = await work.importPluginPlan("voice", landed);
    const id = await idsOf(library, story);
    const alone = ["2 · The read tools", "2.1 · catch_up says what needs the owner", "2.2 · find searches the library", "3 · Speech", "3.1 · It speaks"].map(id);
    const before = await stored(library, alone);
    const options = { held: heldBy([landed, base, branch], [change(base, branch)]) };

    const done = await work.importPluginPlan("voice", branch, options);

    const now = await idsOf(library, story);
    assert.deepEqual(sorted(done.added), sorted([now("1.4 · A wrong host is answered 421"), now("6 · Notes"), now("6.1 · A note is listed")]));
    assert.deepEqual(sorted(done.edited), sorted([story, id("1 · The address"), id(WRONG_PATH), id(SLOW)]));
    assert.deepEqual(sorted(done.retired), sorted([id(WRONG_METHOD), id("4 · Old notes"), id("4.1 · A note is kept")]));
    const apart = sorted([story, id("1 · The address"), id(SLOW), ...alone, "2.3 · open reads one record", "5 · The write tools", "5.1 · save_note keeps a note"]);
    assert.deepEqual(sorted(done.apart), apart);
    assert.deepEqual([done.left, done.stood], [[], []], "what the branch did not touch is apart, not left or stood");

    assert.deepEqual((await records.get(story))?.fields, { title: "Voice", description: "Talk to storytree", text: "How it is reached.", plugin: "voice" });
    assert.deepEqual((await records.get(id("1 · The address")))?.fields, { title: "1 · The address", description: "The port and path it listens on.", proposed: true, story });
    assert.deepEqual((await records.get(id(SLOW)))?.fields, { title: SLOW, description: "A minute is enough.", capability: id("1 · The address") });
    assert.deepEqual(await stored(library, alone), before, "nothing is written to what the branch did not touch");
    assert.deepEqual(await titlesOf(library, story), [
      ["1 · The address", [`${WRONG_PATH} with its reason`, SLOW, "1.4 · A wrong host is answered 421"]],
      ["2 · The read tools", ["2.1 · catch_up says what needs the owner", "2.2 · find searches the library"]],
      ["3 · Speech", ["3.1 · It speaks"]],
      ["6 · Notes", ["6.1 · A note is listed"]],
    ]);

    const history = await transactions.history();
    const again = await work.importPluginPlan("voice", branch, options);
    assert.deepEqual([again.added, again.edited, again.retired], [[], [], []]);
    assert.deepEqual(sorted(again.apart), apart);
    assert.deepEqual(await transactions.history(), history, "a second import writes nothing");
  }));

  test("4.72 a plugin with no story yet is imported whole whatever the changes say; once it has one, an empty list of changes writes nothing and answers every difference apart", () => withLibrary(backend, async (library) => {
    const { work, transactions } = library;
    const first = planOf({}, capability("1 · The address", [WRONG_PATH, WRONG_METHOD]), capability("2 · Speech", ["2.1 · It speaks"]));

    const whole = await work.importPluginPlan("voice", first, { held: heldBy([first], []) });
    assert.deepEqual(await titlesOf(library, whole.story), [["1 · The address", [WRONG_PATH, WRONG_METHOD]], ["2 · Speech", ["2.1 · It speaks"]]]);
    assert.equal(whole.added.length, 6);
    assert.deepEqual(whole.apart ?? [], []);

    const id = await idsOf(library, whole.story);
    const next = planOf({ description: "By voice" }, capability("1 · The address and its guards", [`${WRONG_PATH} with its reason`, SLOW]), capability("3 · Notes", ["3.1 · A note is kept"]));
    const history = await transactions.history();
    const done = await work.importPluginPlan("voice", next, { held: heldBy([first, next], []) });
    assert.deepEqual([done.added, done.edited, done.retired, done.left, done.stood], [[], [], [], [], []]);
    assert.deepEqual(sorted(done.apart), sorted([whole.story, id("1 · The address"), id(WRONG_PATH), id(WRONG_METHOD), SLOW, id("2 · Speech"), id("2.1 · It speaks"), "3 · Notes", "3.1 · A note is kept"]));
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("4.72 dependsOn is written only where the branch changed it, as edges and stored ids, and a capability's other changed field is written without its untouched dependsOn", () => withLibrary(backend, async (library) => {
    const { work, records, transactions } = library;
    const other = await work.addStory({ title: "Desktop app" });
    const window = await work.addCapability({ title: "Window", story: other.id });
    const tray = await work.addCapability({ title: "Tray", story: other.id });
    const address = capability("1 · The address", []);
    const landed = planOf({}, address, capability("2 · Speech", [], { description: "It speaks." }), capability("3 · Notes", [], { description: "It notes." }));
    const { story } = await work.importPluginPlan("voice", landed);
    const id = await idsOf(library, story);
    const [one, two, three] = [id("1 · The address"), id("2 · Speech"), id("3 · Notes")];
    const base = planOf({}, address, capability("2 · Speech", [], { description: "It speaks.", dependsOn: [one, window.id] }), capability("3 · Notes", [], { description: "It takes notes.", dependsOn: [window.id] }));
    const branch = planOf({}, address, capability("2 · Speech", [], { description: "It says what it heard.", dependsOn: [one, window.id] }), capability("3 · Notes", [], { description: "It takes notes.", dependsOn: [one, window.id, tray.id] }));

    const done = await work.importPluginPlan("voice", branch, { held: heldBy([landed, base, branch], [change(base, branch)]) });

    assert.deepEqual(sorted(done.edited), sorted([two, three]));
    assert.deepEqual([done.added, done.retired], [[], []]);
    assert.deepEqual(sorted(done.apart), sorted([two, three]));
    const fields = async (at: string) => (await transactions.get(at))?.fields as { description?: string; dependsOn?: string[] };
    assert.equal((await fields(two)).description, "It says what it heard.");
    assert.deepEqual(await work.dependsOn(two), []);
    assert.equal((await fields(three)).description, "It notes.");
    assert.deepEqual((await fields(three)).dependsOn, [window.id, tray.id]);
    assert.deepEqual((await records.list("edge")).map((edge) => edge.fields), [{ from: three, to: one }]);
  }));

  test("4.72 a record added, retitled, then dropped or put back across several of the branch's changes is retired or put back, though the first and last versions agree", () => withLibrary(backend, async (library) => {
    const { work } = library;
    const speech = capability("2 · Speech", ["2.1 · It speaks"]);
    const address = capability("1 · The address", [`${WRONG_PATH} with its reason`, WRONG_METHOD]);
    const base = planOf({}, capability("1 · The address", [WRONG_PATH]), speech);
    const between = planOf({}, address, speech);
    const { story } = await work.importPluginPlan("voice", planOf({}, address, capability("2 · Speech", [])));
    const id = await idsOf(library, story);

    const done = await work.importPluginPlan("voice", base, { held: heldBy([base, between], [change(base, between), change(between, base), change(base, base)]) });

    assert.deepEqual(done.edited, [id(`${WRONG_PATH} with its reason`)]);
    assert.deepEqual(done.retired, [id(WRONG_METHOD)]);
    assert.deepEqual(done.added, []);
    assert.deepEqual(done.apart, ["2.1 · It speaks"]);
    assert.deepEqual(await titlesOf(library, story), [["1 · The address", [WRONG_PATH]], ["2 · Speech", []]]);
  }));

  test("4.72 a touched record another lane changed since the branch's versions is still reported stood, or left, and not written", () => withLibrary(backend, async (library) => {
    const { work, transactions } = library;
    const cut = planOf({}, capability("1 · The address", [WRONG_PATH, WRONG_METHOD]));
    const { story } = await work.importPluginPlan("voice", cut);
    const another = planOf({}, capability("1 · The address", ["1.1 · An unknown path is answered 404", "1.2 · A wrong verb is answered 405"]));
    await work.importPluginPlan("voice", another);
    const id = await idsOf(library, story);
    const branch = planOf({}, capability("1 · The address", [`${WRONG_PATH} with its reason`]));
    const history = await transactions.history();

    const done = await work.importPluginPlan("voice", branch, { held: heldBy([cut, branch], [change(cut, branch)]) });

    assert.deepEqual(done.stood, [id("1.1 · An unknown path is answered 404")]);
    assert.deepEqual(done.left, [id("1.2 · A wrong verb is answered 405")]);
    assert.deepEqual([done.added, done.edited, done.retired, done.apart], [[], [], [], []]);
    assert.deepEqual(await transactions.history(), history, "nothing was written");
  }));

  test("4.72 an untouched dependsOn naming a retired capability, or an untouched contract number another lane took, does not refuse the import; the branch's own such dependsOn or number still does, writing nothing", () => withLibrary(backend, async (library) => {
    const { work, records, transactions } = library;
    const other = await work.addStory({ title: "Desktop app" });
    const window = await work.addCapability({ title: "Window", story: other.id });
    const speech = capability("2 · Speech", []);
    const cut = planOf({}, capability("1 · The address", [WRONG_PATH]), speech);
    await work.importPluginPlan("voice", cut);
    const another = planOf({}, capability("1 · The address", [WRONG_PATH, WRONG_METHOD]), speech);
    const { story } = await work.importPluginPlan("voice", another, { actor: "session:lane-a", held: heldBy([cut, another], [change(cut, another)]) });
    const id = await idsOf(library, story);
    await records.retire(window.id, "overtaken");
    const gone = capability("2 · Speech", [], { dependsOn: [window.id] });
    const mine = "1.2 · A slow request is cut off";
    const base = planOf({}, capability("1 · The address", [WRONG_PATH, mine]), gone);
    const branch = planOf({}, capability("1 · The address", [WRONG_PATH, mine, "1.3 · A wrong host is answered 421"]), gone);
    const theirs = await records.get(id(WRONG_METHOD));

    const done = await work.importPluginPlan("voice", branch, { held: heldBy([cut, base, branch], [change(base, branch)]) });

    assert.deepEqual(done.added, [(await idsOf(library, story))("1.3 · A wrong host is answered 421")]);
    assert.deepEqual([done.edited, done.retired], [[], []]);
    assert.deepEqual(sorted(done.apart), sorted([id(WRONG_METHOD), id("2 · Speech")]));
    assert.deepEqual(await records.get(id(WRONG_METHOD)), theirs);

    const history = await transactions.history();
    const linked = planOf({}, cut.capabilities[0]!, gone);
    await assert.rejects(work.importPluginPlan("voice", linked, { held: heldBy([cut, linked], [change(cut, linked)]) }), missingReference("dependsOn", window.id));
    const numbered = planOf({}, capability("1 · The address", [WRONG_PATH, mine]), speech);
    await assert.rejects(
      work.importPluginPlan("voice", numbered, { held: heldBy([cut, numbered], [change(cut, numbered)]) }),
      (error: unknown) => {
        assert.ok(error instanceof SchemaError, String(error));
        for (const part of [id(WRONG_METHOD), WRONG_METHOD, "session:lane-a"]) assert.ok(error.message.includes(part), `the refusal names ${part}: ${error.message}`);
        return true;
      },
    );
    assert.deepEqual(await transactions.history(), history, "neither refusal wrote anything");
  }));

  test("4.73 a branch's added or retitled contract on a capability the library does not hold and the branch did not add is refused naming the capability, with none of the branch's other changes written; on a capability the branch adds it is written", () => withLibrary(backend, async (library) => {
    const { work, transactions } = library;
    const address = capability("1 · The address", [WRONG_PATH]);
    const reads = capability("2 · The read tools", ["2.1 · catch_up says what needs the owner"]);
    const cut = planOf({}, address, reads);
    await work.importPluginPlan("voice", cut);
    const { story } = await work.importPluginPlan("voice", planOf({}, address));
    const own = capability("1 · The address", [WRONG_PATH, WRONG_METHOD]);
    const history = await transactions.history();
    const naming = (error: unknown) => {
      assert.ok(error instanceof SchemaError, String(error));
      assert.match(error.message, /2 · The read tools|capability 2\b/);
      return true;
    };
    for (const contracts of [["2.1 · catch_up says what needs the owner", "2.2 · find searches the library"], ["2.1 · catch_up says what needs him"]]) {
      const branch = planOf({}, own, capability("2 · The read tools", contracts));
      await assert.rejects(work.importPluginPlan("voice", branch, { held: heldBy([cut, branch], [change(cut, branch)]) }), naming, contracts.join(", "));
      assert.deepEqual(await transactions.history(), history, "nothing was written");
    }

    const added = planOf({}, address, reads, capability("3 · Notes", ["3.1 · A note is kept"]));
    const later = planOf({}, address, reads, capability("3 · Notes", ["3.1 · A note is kept", "3.2 · A note is listed"]));
    const done = await work.importPluginPlan("voice", later, { held: heldBy([cut, added, later], [change(cut, later), change(cut, added), change(added, later)]) });

    const id = await idsOf(library, story);
    assert.deepEqual(sorted(done.added), sorted([id("3 · Notes"), id("3.1 · A note is kept"), id("3.2 · A note is listed")]));
    assert.deepEqual(sorted(done.apart), ["2 · The read tools", "2.1 · catch_up says what needs the owner"]);
    assert.deepEqual(await titlesOf(library, story), [["1 · The address", [WRONG_PATH]], ["3 · Notes", ["3.1 · A note is kept", "3.2 · A note is listed"]]]);
  }));
});
