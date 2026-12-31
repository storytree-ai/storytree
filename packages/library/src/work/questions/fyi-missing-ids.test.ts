import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { test, type TestContext } from "node:test";

import { LIBRARY_FAMILIES, type LibraryVerbContext } from "../../door/commands/index.js";
import { connect } from "../../index.js";
import { testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { commandInput } from "../../verbs/command-input.js";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbInputs } from "../../verbs/verb.js";

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };

async function fyiVerbs(t: TestContext) {
  const storytree = await connect({ url: testServerUrl() });
  const project = uniqueProjectName();
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const library = await storytree.openProject(project);
  const family = LIBRARY_FAMILIES.find((one) => one.name === "fyi")!;
  const verbOf = (name: string): Verb<VerbInputs, LibraryVerbContext> => family.verbs.find((one) => mounted(one.command) && one.command.name === name)!;
  const context: LibraryVerbContext = {
    library, project, session: "lane", folder: tmpdir(), writer: { actor: "session:lane" },
    claims: async () => [],
    testedNumbers: async () => ({ tested: [], untested: [] }),
  };
  const act = async (name: string, inputs: Parameters<Verb<VerbInputs, LibraryVerbContext>["act"]>[0]) => (await verbOf(name).act(inputs, context, WORDS)).text;
  const record = async (flags: Readonly<Record<string, string>>): Promise<string> => {
    const input = commandInput(verbOf("new"), { word: () => undefined, flag: (flag) => flags[flag], flags: (flag) => (flags[flag] === undefined ? [] : [flags[flag]]), has: (flag) => flag in flags, names: () => Object.keys(flags) });
    return (await verbOf("new").act(input, context, WORDS)).text;
  };
  const newFyi = async (title: string, about: string): Promise<string> => {
    const said = await record({ title, about, what: "What happened", by: "session:s" });
    const id = /fyi_[0-9a-f]{12}/.exec(said)?.[0];
    assert.ok(id, said);
    return id;
  };
  return { library, act, record, newFyi };
}

test("12.52 · fyi new --arc, reason, heard, unheard, place and read, given an id the library does not hold, never written or retired, are refused naming the project whose library was searched, writing nothing; a live record of another kind is refused without it, and ids of both sorts are each said in their own way", async (t) => {
  const { library, act, record, newFyi } = await fyiVerbs(t);
  const project = library.name;
  const arc = await library.createArc({ title: "Launch", intent: "An intent", endState: "An end state" });
  const goneArc = await library.createArc({ title: "Old launch", intent: "An intent", endState: "An end state" });
  await library.retire(goneArc.id, "overtaken");
  const term = await library.defineTerm({ term: "Courier", meaning: "A bird that carries post." });
  const waiting = await newFyi("A build started", "PR #1");
  const heard = await newFyi("A check was queued", "PR #2");
  await act("heard", { ids: [heard] });
  const gone = await newFyi("A branch was cut", "PR #3");
  await library.retire(gone, "overtaken");
  const [never, neverArc] = ["fyi_000000000000", "arc_000000000000"];
  const { cursor } = await library.changesSince(0);

  const refusalOf = (answer: Promise<string>) => answer.then(
    (text) => `answered: ${text}`,
    (error: unknown) => (error instanceof VerbRefusal ? error.message : `failed: ${String(error)}`),
  );
  const fresh = (about: string) => refusalOf(record({ title: "Refused", what: "No", about: "PR #4", by: "session:s", arc: about }));
  const reasonOf = (id: string) => refusalOf(act("reason", { id, reason: "broken" }));
  const readOf = (id: string) => refusalOf(act("read", { id }));
  const inProject = ` in project "${project}"`;

  const mark = async (verb: string, held: string, flags: Readonly<Record<string, string>>) => {
    const given = (ids: string[]) => refusalOf(act(verb, { ids, ...flags }));
    return {
      notHeld: await given([held, never, gone]),
      otherKind: await given([term.id, held, arc.id]),
      both: await given([term.id, never, held, arc.id, gone]),
    };
  };
  const marked = (said: string) => ({
    notHeld: `no FYI ${never}, ${gone}${inProject}; ${said}`,
    otherKind: `no FYI ${term.id}, ${arc.id}; ${said}`,
    both: `no FYI ${never}, ${gone}${inProject}, and no FYI ${term.id}, ${arc.id}; ${said}`,
  });

  assert.deepEqual(
    {
      heard: await mark("heard", waiting, {}),
      unheard: await mark("unheard", heard, {}),
      place: await mark("place", waiting, { arc: arc.id }),
      newArcNeverWritten: await fresh(neverArc),
      newArcRetired: await fresh(goneArc.id),
      newArcOtherKind: await fresh(term.id),
      reasonNeverWritten: await reasonOf(never),
      reasonRetired: await reasonOf(gone),
      reasonOtherKind: await reasonOf(term.id),
      readNeverWritten: await readOf(never),
      readRetired: await readOf(gone),
      readOtherKind: await readOf(term.id),
      placeArcNeverWritten: await refusalOf(act("place", { ids: [waiting], arc: neverArc })),
      placeArcRetired: await refusalOf(act("place", { ids: [waiting], arc: goneArc.id })),
      placeArcOtherKind: await refusalOf(act("place", { ids: [waiting], arc: term.id })),
    },
    {
      heard: marked("nothing was marked heard"),
      unheard: marked("nothing was marked unheard"),
      place: marked("nothing was placed"),
      newArcNeverWritten: `no arc ${neverArc}${inProject}; nothing was recorded`,
      newArcRetired: `no arc ${goneArc.id}${inProject}; nothing was recorded`,
      newArcOtherKind: `no arc ${term.id}; nothing was recorded`,
      reasonNeverWritten: `no FYI ${never}${inProject}; nothing was recorded`,
      reasonRetired: `no FYI ${gone}${inProject}; nothing was recorded`,
      reasonOtherKind: `no FYI ${term.id}; nothing was recorded`,
      readNeverWritten: `"${never}" is not an FYI${inProject}`,
      readRetired: `"${gone}" is not an FYI${inProject}`,
      readOtherKind: `"${term.id}" is not an FYI`,
      placeArcNeverWritten: `no arc ${neverArc}${inProject}; nothing was placed`,
      placeArcRetired: `no arc ${goneArc.id}${inProject}; nothing was placed`,
      placeArcOtherKind: `no arc ${term.id}; nothing was placed`,
    },
  );

  assert.deepEqual((await library.changesSince(cursor)).changes, [], "a refused call writes nothing");
});
