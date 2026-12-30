import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { mounted, VerbRefusal, type DoorWords, type Verb, type VerbContext, type VerbInputs } from "@storytree/library/verbs";
import { withLibrary } from "@storytree/library/testing/pg";
import { removeTemp } from "@storytree/test-waits";

import { CODE_MEASURES_FAMILIES } from "./verbs.js";

import { scorecardOf, scorecardText, type Lead, type Scorecard } from "./scorecard.js";
import type { Tree } from "./tree.js";

const SRC = "packages/p/src";
const unit = (...files: string[]) => ({ files: files.map((file) => `${SRC}/${file}`) });
const times = (count: number, made: { files: readonly string[] }) => Array.from({ length: count }, () => made);

const TREE: Tree = {
  nodes: [
    { id: "P", title: "Pages" },
    { id: "Q", title: "Queues" },
    { id: "E", title: "Epsilon" },
    { id: "A", title: "Alpha", parent: "P" },
    { id: "B", title: "Beta", parent: "P" },
    { id: "C", title: "Gamma", parent: "Q" },
    { id: "D", title: "Delta", parent: "Q" },
  ],
  ownerOf: Object.fromEntries(([["a.ts", "A"], ["b.ts", "B"], ["c.ts", "C"], ["d.ts", "D"], ["e.ts", "E"]] as [string, string][]).map(([file, id]) => [`${SRC}/${file}`, id])),
  unplaced: [],
};

const UNITS = [
  ...times(5, unit("a.ts", "c.ts", "d.ts")),
  ...times(5, unit("a.ts", "b.ts", "d.ts", "e.ts")),
  ...times(6, unit("d.ts", "e.ts")),
  ...times(4, unit("d.ts")),
];

const leadsOf = (guidance: readonly Lead[]) => guidance.map((lead) => (lead.kind === "merge-or-nest" ? [lead.kind, [lead.a, lead.b].sort(), lead.lift] : [lead.kind, lead.parent, lead.lift])).sort((x, y) => String(x[0]).localeCompare(String(y[0])));

test("5.9 · the scorecard's guidance leads are merge-or-nest for a pair at lift 2 or more split across top-level groups, and no change family for a parent whose children's pairs average lift 1 or less, apart from its readings, which carry no split candidates and a grouping with no TurboMQ", () => {
  const card = scorecardOf({ tree: TREE, units: UNITS, imports: [] });
  assert.deepEqual(leadsOf(card.guidance), [
    ["merge-or-nest", ["A", "C"], 2],
    ["no-change-family", "Q", 1],
  ], "Alpha–Gamma at lift 2 across Pages and Queues; Alpha–Beta at lift 2 sit in one group; Beta–Epsilon at 1.8 is under 2; Queues' Gamma–Delta average 1; Pages' Alpha–Beta average 2");
  assert.deepEqual(Object.keys(card.readings).sort(), ["boundaries", "cycleGate", "cycles", "deepModules", "depths", "entries", "grouping", "inversions", "meetDepths", "nodes", "pairs", "reuse", "technicalNames", "unplaced"], "every measured reading on the card, the leads apart from them, and no split candidates");
  assert.deepEqual(Object.keys(card.readings.grouping).sort(), ["inside", "runs"], "the grouping reads its inside share, no TurboMQ");
});

test("5.9 · the printed scorecard puts the readings first and the leads under a Guidance heading after them, each naming its nodes by title, with no verdict and no TurboMQ", () => {
  const text = scorecardText(scorecardOf({ tree: TREE, units: UNITS, imports: [] }));
  const at = text.search(/^Guidance\b/m);
  assert.ok(at > 0, `a Guidance heading after the readings:\n${text}`);
  const readings = text.slice(0, at);
  const guidance = text.slice(at);
  assert.match(readings, /^Readings\b/m, "a Readings heading");
  assert.match(readings, /co-change inside groups/, "the grouping's reading is among the readings");
  assert.doesNotMatch(text, /TurboMQ/, "no TurboMQ printed");
  assert.doesNotMatch(readings, /merge-or-nest|no change family/i, "no lead among the readings");
  const merge = guidance.split("\n").filter((line) => /merge-or-nest/i.test(line));
  assert.equal(merge.length, 1, `one merge-or-nest lead:\n${guidance}`);
  assert.match(merge[0]!, /Alpha/);
  assert.match(merge[0]!, /Gamma/);
  const family = guidance.split("\n").filter((line) => /no change family/i.test(line));
  assert.equal(family.length, 1, `one no change family lead:\n${guidance}`);
  assert.match(family[0]!, /Queues/);
  assert.equal(text.match(/cycle gate/gi)?.length, 1, "one sibling-cycle gate line");
  assert.doesNotMatch(text.replace(/^.*cycle gate.*$/gim, ""), /\b(pass(ed)?|fail(ed|s)?|verdict)\b/i, "report only: no verdict but the sibling-cycle gate's");
});

const WORDS: DoorWords = { door: "command", say: (step) => `storytree ${step.command}` };
const PACKAGE = "packages/tree-fixture";

function checkout(t: TestContext, files: Readonly<Record<string, string>> = {}, repository: Readonly<Record<string, string>> = {}): string {
  const folder = mkdtempSync(path.join(tmpdir(), "tree-verb-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Tree test", "-c", "user.email=tree@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(folder, file)), { recursive: true });
    writeFileSync(path.join(folder, file), text);
  };
  git("init", "-q", "-b", "main");
  write("package.json", '{ "name": "fixture", "private": true }\n');
  write(`${PACKAGE}/package.json`, '{ "name": "@ws/tree-fixture", "exports": { ".": "./src/a.ts" } }\n');
  for (const name of ["a", "c", "e"]) write(`${PACKAGE}/src/${name}.ts`, `export const ${name} = 0;\n`);
  for (const [file, text] of Object.entries(files)) write(`${PACKAGE}/src/${file}`, text);
  for (const [file, text] of Object.entries(repository)) write(file, text);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  const rounds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((round) => ({ round, names: round <= 5 ? ["a", "c"] : ["e"] }));
  const start = Math.floor(Date.now() / 1000);
  const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}\n`;
  const stream = rounds.map(({ round, names }) => {
    const changes = names.map((name) => `M 100644 inline ${PACKAGE}/src/${name}.ts\n${data(`export const ${name} = ${round};\n`)}`).join("");
    const previous = round === 1 ? "refs/heads/main^0" : `:${round * 2 - 1}`;
    const committer = (offset: number) => `committer Tree test <tree@example.test> ${start + round * 2 + offset} +0000\n`;
    return [
      `commit refs/heads/round-${round}\n`, `mark :${round * 2}\n`, committer(0), data(`round ${round}`), `from ${previous}\n`, changes,
      "commit refs/heads/main\n", `mark :${round * 2 + 1}\n`, committer(1), data(`Merge round ${round}`), `from ${previous}\n`, `merge :${round * 2}\n`, changes,
    ].join("");
  }).join("");
  execFileSync("git", ["fast-import", "--quiet", "--force"], { cwd: folder, input: stream });
  git("reset", "-q", "--hard", "main");
  return folder;
}

function treeVerb(): Verb<VerbInputs, VerbContext> {
  const family = CODE_MEASURES_FAMILIES.find((one) => one.name === "code-measures");
  const verb = family?.verbs.find((one) => mounted(one.command) && one.command.name === "tree") as Verb<VerbInputs, VerbContext> | undefined;
  assert.ok(verb !== undefined, "the code-measures family has a tree verb");
  return verb;
}

test("5.9 · storytree code-measures tree <story> --tree <file> grades the proposed tree over the checkout's merge history, printing readings apart from guidance and the same as JSON, neither carrying TurboMQ or split candidates, writing nothing and answering", async (t) => {
  const tree = treeVerb();
  assert.equal(tree.writes, undefined, "it declares no write: report only");
  const folder = checkout(t);
  const proposal = path.join(folder, "proposal.json");
  writeFileSync(proposal, JSON.stringify({
    nodes: [
      { id: "P", title: "Pages" },
      { id: "A", title: "Alpha", parent: "P", files: [`${PACKAGE}/src/a.ts`] },
      { id: "Q", title: "Queues" },
      { id: "C", title: "Gamma", parent: "Q", files: [`${PACKAGE}/src/c.ts`] },
      { id: "E", title: "Epsilon", files: [`${PACKAGE}/src/e.ts`] },
    ],
  }));

  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const before = await library.latestChanges();
    const context: VerbContext = { folder, project: library.name, session: "s", library };

    const data = await tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS);
    assert.equal(data.raw, true);
    const card = JSON.parse(data.text) as Scorecard & { readings: { pairs: { a: string; b: string; support: number }[] } };
    assert.deepEqual(card.readings.pairs.map(({ a, b, support }) => [[a, b].sort(), support]), [[["A", "C"], 5]], "Alpha and Gamma changed together in five merges");
    assert.deepEqual(leadsOf(card.guidance), [["merge-or-nest", ["A", "C"], 2]], "lift 5·10/(5·5) = 2 across Pages and Queues");
    assert.doesNotMatch(data.text, /"mq"|"splitCandidates"/, "the JSON carries no TurboMQ and no split candidates");

    const text = (await tree.act({ story: "Tree fixture", tree: proposal, json: false }, context, WORDS)).text;
    const at = text.search(/^Guidance\b/m);
    assert.ok(at > 0 && /^Readings\b/m.test(text.slice(0, at)), `readings, then guidance:\n${text}`);
    assert.match(text.slice(at), /merge-or-nest.*Alpha.*Gamma|merge-or-nest.*Gamma.*Alpha/i);
    assert.doesNotMatch(text, /TurboMQ|split/i, "the print carries no TurboMQ and no split line");

    assert.deepEqual(await library.latestChanges(), before, "nothing written to the library");
  });
});

test("5.9 · storytree code-measures tree <story> without --tree grades the plan's tree: the story's capabilities nested by parent, its source files no capability owns named unplaced", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t);
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Tree fixture" });
    const reading = await library.addCapability({ story: story.id, title: "1 · Reading" });
    const drafts = await library.addCapability({ story: story.id, title: "2 · Drafts", parent: reading.id }, { levels: [`${PACKAGE}/src/drafts`] });
    const context: VerbContext = { folder, project: library.name, session: "s", library };

    const card = JSON.parse((await tree.act({ story: story.id, json: true }, context, WORDS)).text) as Scorecard & { readings: { unplaced: string[] } };
    assert.deepEqual(
      [...card.nodes].map(({ id, parent }) => [id, parent ?? null]).sort(([a], [b]) => String(a).localeCompare(String(b))),
      [[reading.id, null], [drafts.id, reading.id]].sort(([a], [b]) => String(a).localeCompare(String(b))),
    );
    assert.deepEqual([...card.readings.unplaced].sort(), ["a", "c", "e"].map((name) => `${PACKAGE}/src/${name}.ts`), "no test reaches them, so the owner rule gives them no capability");
  });
});

const SPLIT_FILES = {
  "types.ts": "export interface Page { readonly page: number }\nexport interface Queue { readonly queue: number }\n",
  "use.ts": 'import type { Page, Queue } from "./types.js";\nexport const use: [Page, Queue] | undefined = undefined;\n',
};

test("5.15 · storytree code-measures tree <story> --tree <file> reads the file's splits: a split file's types crossing a boundary land on the parts that hold them", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, SPLIT_FILES);
  const proposal = path.join(folder, "proposal.json");
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  writeFileSync(proposal, JSON.stringify({
    nodes: [
      { id: "U", title: "Users", files: [at("use.ts"), at("a.ts"), at("c.ts"), at("e.ts")] },
      { id: "P", title: "Pages", files: [at("pages/types.ts")] },
      { id: "Q", title: "Queues", files: [at("queues/types.ts")] },
    ],
    splits: [{ file: at("types.ts"), into: { [at("pages/types.ts")]: ["Page"], [at("queues/types.ts")]: ["Queue"] } }],
  }));
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const card = JSON.parse((await tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS)).text) as Scorecard;
    assert.deepEqual(card.readings.boundaries.map(({ from, to, types }) => [`${from}→${to}`, types]), [["U→P", ["Page"]], ["U→Q", ["Queue"]]]);
    assert.deepEqual(card.readings.unplaced, [], "the split file left the tree; its parts are taken");
  });
});

test("5.15 · storytree code-measures tree <story> --tree <file> reads the file's retargets: a retargeted import's types cross to its new file", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, SPLIT_FILES);
  const proposal = path.join(folder, "proposal.json");
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  writeFileSync(proposal, JSON.stringify({
    nodes: [
      { id: "U", title: "Users", files: [at("use.ts"), at("a.ts"), at("c.ts"), at("e.ts")] },
      { id: "T", title: "Types", files: [at("types.ts")] },
      { id: "P", title: "Pages", files: [at("pages/types.ts")] },
    ],
    retargets: [{ file: at("use.ts"), from: at("types.ts"), to: at("pages/types.ts"), names: ["Page"] }],
  }));
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const card = JSON.parse((await tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS)).text) as Scorecard;
    assert.deepEqual(card.readings.boundaries.map(({ from, to, types }) => [`${from}→${to}`, types]), [["U→P", ["Page"]], ["U→T", ["Queue"]]]);
  });
});

test("5.15 · a proposed tree file whose splits or retargets are not of their shapes is refused as misuse, naming the list", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t);
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  const nodes = [{ id: "U", title: "Users", files: [at("a.ts"), at("c.ts"), at("e.ts")] }];
  const malformed = [
    { splits: [{ file: at("a.ts"), into: [at("a/one.ts")] }] },
    { splits: [{ file: at("a.ts"), into: { [at("a/one.ts")]: "a" } }] },
    { splits: { file: at("a.ts") } },
    { retargets: [{ file: at("a.ts"), to: at("c.ts") }] },
    { retargets: [{ file: at("a.ts"), from: at("c.ts"), names: "c" }] },
    { retargets: [{ file: at("a.ts"), from: at("c.ts"), to: 3 }] },
  ];
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    for (const [which, extra] of malformed.entries()) {
      const proposal = path.join(folder, `proposal-${which}.json`);
      writeFileSync(proposal, JSON.stringify({ nodes, ...extra }));
      await assert.rejects(tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS), (error: unknown) => {
        assert.ok(error instanceof VerbRefusal, `a refusal for ${JSON.stringify(extra)}, not ${String(error)}`);
        assert.equal(error.misuse, true, `misuse for ${JSON.stringify(extra)}`);
        assert.match(error.message, new RegExp(Object.keys(extra)[0]!), `the malformed list is named for ${JSON.stringify(extra)}`);
        return true;
      });
    }
  });
});

const CYCLE_FILES = {
  "x.ts": 'import { y, type Queue } from "./y.js";\nexport const x = 1;\nexport const xy = (queue: Queue) => [y, queue];\n',
  "y.ts": 'import { x } from "./x.js";\nexport interface Queue { readonly queue: number }\nexport const y = () => x;\n',
  "alpha.test.ts": 'import { test } from "node:test";\nimport { a } from "./a.js";\nimport { x } from "./x.js";\ntest("1.1 · alpha", () => void [a, x]);\n',
  "gamma.test.ts": 'import { test } from "node:test";\nimport { y } from "./y.js";\ntest("2.1 · gamma", () => void y);\n',
};

const OTHER_STORY = {
  "packages/other-fixture/package.json": '{ "name": "@ws/other-fixture" }\n',
  "packages/other-fixture/src/o.ts": 'import { a } from "@ws/tree-fixture";\nexport const o = a;\n',
};

interface Inverted {
  readonly parent: string | null;
  readonly from: string;
  readonly to: string;
  readonly fanIn: { readonly from: number; readonly to: number };
  readonly imports: readonly { readonly from: string; readonly to: string; readonly types: readonly string[] }[];
  readonly planned: boolean | null;
  readonly reexports: readonly string[];
}

const RECORDED = "the plan records this direction as a dependency";
const UNRECORDED = "the plan records no dependency in this direction";
const CANNOT_SAY = "the plan cannot say: an end stands for no planned capability";
const EDGE_BACK = "the edge back comes only from files of re-exports: ";

const BARREL_FILES = {
  ...CYCLE_FILES,
  "y.ts": "export interface Queue { readonly queue: number }\nexport const y = () => 1;\n",
  "barrel.ts": 'export { x } from "./x.js";\n',
  "gamma.test.ts": 'import { test } from "node:test";\nimport { x } from "./barrel.js";\nimport { y } from "./y.js";\ntest("2.1 · gamma", () => void [x, y]);\n',
};

async function inversionRead(tree: Verb<VerbInputs, VerbContext>, context: VerbContext, inputs: { readonly story: string; readonly tree?: string }): Promise<{ inversions: readonly Inverted[]; line: string }> {
  const card = JSON.parse((await tree.act({ ...inputs, json: true }, context, WORDS)).text) as Scorecard & { readings: { inversions: readonly Inverted[] } };
  const text = (await tree.act({ ...inputs, json: false }, context, WORDS)).text;
  const line = text.slice(0, text.search(/^Guidance\b/m)).split("\n").find((one) => /^ {2}inverted\b/.test(one));
  assert.ok(line !== undefined, `an inverted line among the readings:\n${text}`);
  return { inversions: card.readings.inversions, line };
}

test("5.16 · storytree code-measures tree <story> --tree <file> names an inversion from a sibling cycle, another story's package importing into a node raising its fan-in, in JSON and on the printed inverted line", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, CYCLE_FILES, OTHER_STORY);
  const proposal = path.join(folder, "proposal.json");
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  writeFileSync(proposal, JSON.stringify({
    nodes: [
      { id: "A", title: "Alpha", files: [at("a.ts"), at("x.ts")] },
      { id: "G", title: "Gamma", files: [at("y.ts"), at("c.ts"), at("e.ts")] },
    ],
  }));
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    await library.addStory({ title: "Other fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const card = JSON.parse((await tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS)).text) as Scorecard & { readings: { inversions?: readonly Inverted[] } };
    assert.deepEqual(card.readings.inversions, [{ parent: null, from: "A", to: "G", fanIn: { from: 2, to: 1 }, imports: [{ from: "A", to: "G", types: ["Queue"] }], planned: null, reexports: [] }], "Alpha is imported by Gamma and by Other fixture's o.ts, Gamma by Alpha alone");
    const text = (await tree.act({ story: "Tree fixture", tree: proposal, json: false }, context, WORDS)).text;
    const inverted = text.slice(0, text.search(/^Guidance\b/m)).split("\n").find((line) => /^ {2}inverted\b/.test(line));
    assert.ok(inverted !== undefined, `an inverted line among the readings:\n${text}`);
    assert.match(inverted, /under the top level, Alpha \(fan-in 2\) → Gamma \(fan-in 1\)/);
    assert.match(inverted, /Alpha → Gamma: Queue/);
  });
});

test("5.16 · storytree code-measures tree <story> without --tree names an inversion among the plan's capabilities, another story's package importing into one raising its fan-in", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, CYCLE_FILES, OTHER_STORY);
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Tree fixture" });
    await library.addStory({ title: "Other fixture" });
    const alpha = await library.addCapability({ story: story.id, title: "1 · Alpha" });
    const gamma = await library.addCapability({ story: story.id, title: "2 · Gamma" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const card = JSON.parse((await tree.act({ story: story.id, json: true }, context, WORDS)).text) as Scorecard & { readings: { inversions?: readonly Inverted[] } };
    assert.deepEqual(card.readings.inversions, [{ parent: null, from: alpha.id, to: gamma.id, fanIn: { from: 2, to: 1 }, imports: [{ from: alpha.id, to: gamma.id, types: ["Queue"] }], planned: false, reexports: [] }], "Alpha's tests reach a.ts and x.ts, Gamma's y.ts; Other fixture's o.ts imports a.ts through the package's entry");
    const text = (await tree.act({ story: story.id, json: false }, context, WORDS)).text;
    assert.match(text.slice(0, text.search(/^Guidance\b/m)), /^ {2}inverted .*under the top level, 1 · Alpha \(fan-in 2\) → 2 · Gamma \(fan-in 1\).*1 · Alpha → 2 · Gamma: Queue/m);
  });
});

test("5.20 · storytree code-measures tree <story> without --tree says of an inverted edge that the plan records no dependency in its direction, and, once the first capability depends on the second, that it records one, in JSON and on the printed inverted line, naming no file of re-exports for an ordinary edge back", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, CYCLE_FILES, OTHER_STORY);
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Tree fixture" });
    await library.addStory({ title: "Other fixture" });
    const alpha = await library.addCapability({ story: story.id, title: "1 · Alpha" });
    const gamma = await library.addCapability({ story: story.id, title: "2 · Gamma" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const before = await inversionRead(tree, context, { story: story.id });
    assert.deepEqual(before.inversions.map(({ from, to, planned }) => [from, to, planned]), [[alpha.id, gamma.id, false]]);
    assert.match(before.line, new RegExp(`\\[1 · Alpha → 2 · Gamma: Queue\\]\\W*${UNRECORDED}`));
    await library.editCapability(alpha.id, { dependsOn: [gamma.id] });
    const after = await inversionRead(tree, context, { story: story.id });
    assert.deepEqual(after.inversions.map(({ from, to, planned }) => [from, to, planned]), [[alpha.id, gamma.id, true]]);
    assert.match(after.line, new RegExp(`\\[1 · Alpha → 2 · Gamma: Queue\\]\\W*${RECORDED}`));
    assert.doesNotMatch(after.line, /edge back/);
  });
});

test("5.20, 5.21 · storytree code-measures tree <story> --tree <file> reads a node's capability from the id it carries or the number it names, says it cannot say for a node standing for none, and names the re-export file that alone makes the edge back, in JSON and on the printed inverted line", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, BARREL_FILES, OTHER_STORY);
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  const gammaFiles = [at("y.ts"), at("barrel.ts"), at("c.ts"), at("e.ts")];
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Tree fixture" });
    await library.addStory({ title: "Other fixture" });
    const gamma = await library.addCapability({ story: story.id, title: "2 · Gamma" });
    await library.addCapability({ story: story.id, title: "1 · Alpha", dependsOn: [gamma.id] });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const proposed = async (name: string, gammaId: string) => {
      const proposal = path.join(folder, name);
      writeFileSync(proposal, JSON.stringify({ nodes: [{ id: "A", title: "Alpha", capabilities: [1], files: [at("a.ts"), at("x.ts")] }, { id: gammaId, title: "Gamma", files: gammaFiles }] }));
      return inversionRead(tree, context, { story: story.id, tree: proposal });
    };
    const bracket = `\\[Alpha → Gamma: Queue\\]\\W*`;
    const back = `\\W+${EDGE_BACK}packages/tree-fixture/src/barrel\\.ts`;

    const stood = await proposed("stood.json", gamma.id);
    assert.deepEqual(stood.inversions.map(({ from, to, planned, reexports }) => [from, to, planned, reexports]), [["A", gamma.id, true, [at("barrel.ts")]]]);
    assert.match(stood.line, new RegExp(`${bracket}${RECORDED}${back}`));

    const unstood = await proposed("unstood.json", "G");
    assert.deepEqual(unstood.inversions.map(({ from, to, planned, reexports }) => [from, to, planned, reexports]), [["A", "G", null, [at("barrel.ts")]]]);
    assert.match(unstood.line, new RegExp(`${bracket}${CANNOT_SAY}${back}`));
  });
});

test("5.2 · storytree code-measures tree <story> --tree <file> on a checkout behind origin/main reads co-change from the checked-out commit's merges, not origin/main's", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t);
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Tree test", "-c", "user.email=tree@example.test", "-c", "commit.gpgsign=false", ...args], { cwd: folder, encoding: "utf8" }).trim();
  git("checkout", "-q", "-b", "ahead");
  for (let round = 11; round <= 15; round++) {
    git("checkout", "-q", "-b", `round-${round}`);
    for (const name of ["a", "e"]) writeFileSync(path.join(folder, PACKAGE, "src", `${name}.ts`), `export const ${name} = ${round};\n`);
    git("add", "-A");
    git("commit", "-q", "-m", `round ${round}`);
    git("checkout", "-q", "ahead");
    git("merge", "-q", "--no-ff", "-m", `Merge round ${round}`, `round-${round}`);
  }
  git("update-ref", "refs/remotes/origin/main", "ahead");
  git("checkout", "-q", "main");
  git("config", "remote.origin.url", "https://example.test/tree-fixture.git");
  const proposal = path.join(folder, "proposal.json");
  writeFileSync(proposal, JSON.stringify({
    nodes: [
      { id: "A", title: "Alpha", files: [`${PACKAGE}/src/a.ts`] },
      { id: "C", title: "Gamma", files: [`${PACKAGE}/src/c.ts`] },
      { id: "E", title: "Epsilon", files: [`${PACKAGE}/src/e.ts`] },
    ],
  }));
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const card = JSON.parse((await tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS)).text) as Scorecard & { readings: { pairs: { a: string; b: string; support: number }[] } };
    assert.deepEqual(card.readings.pairs.map(({ a, b, support }) => [[a, b].sort(), support]), [[["A", "C"], 5]], "HEAD's ten merges pair Alpha with Gamma five times; origin/main's five later merges pairing Alpha with Epsilon are not on HEAD's history");
  });
});

interface DeepModules {
  readonly nodes: readonly { readonly id: string; readonly entry: string | null; readonly exported: number; readonly entryLines: number; readonly behindLines: number }[];
  readonly summary: { readonly nodes: number; readonly withEntry: number; readonly exported: number; readonly entryLines: number; readonly behindLines: number };
}

test("5.17 · storytree code-measures tree <story> --tree <file> reads each node's deep modules from the checkout's files' code lines, a split's new part, with no text at the commit, reading no lines", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, SPLIT_FILES);
  const proposal = path.join(folder, "proposal.json");
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  writeFileSync(proposal, JSON.stringify({
    nodes: [
      { id: "U", title: "Users", entry: at("use.ts"), files: [at("use.ts"), at("a.ts"), at("c.ts"), at("e.ts")] },
      { id: "P", title: "Pages", entry: at("pages/types.ts"), files: [at("pages/types.ts")] },
      { id: "Q", title: "Queues", files: [at("queues/types.ts")] },
    ],
    splits: [{ file: at("types.ts"), into: { [at("pages/types.ts")]: ["Page"], [at("queues/types.ts")]: ["Queue"] } }],
  }));
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const card = JSON.parse((await tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS)).text) as Scorecard & { readings: { deepModules?: DeepModules } };
    assert.deepEqual(card.readings.deepModules, {
      nodes: [
        { id: "U", entry: at("use.ts"), exported: 1, entryLines: 2, behindLines: 3 },
        { id: "P", entry: at("pages/types.ts"), exported: 1, entryLines: 0, behindLines: 0 },
        { id: "Q", entry: null, exported: 0, entryLines: 0, behindLines: 0 },
      ],
      summary: { nodes: 3, withEntry: 2, exported: 2, entryLines: 2, behindLines: 3 },
    }, "use.ts holds two code lines and a.ts, c.ts and e.ts one each; types.ts's two lines leave the tree with it, and its parts have no text at the commit");
  });
});

const EMIT_FILES = {
  "alpha.test.ts": 'import { test } from "node:test";\nimport { a } from "./a.js";\ntest("1.1 · alpha", () => void a);\n',
  "gamma.test.ts": 'import { test } from "node:test";\nimport { c } from "./c.js";\ntest("2.1 · gamma", () => void c);\n',
  "epsilon.test.ts": 'import { test } from "node:test";\nimport { e } from "./e.js";\ntest("3.1 · epsilon", () => void e);\n',
};

interface Emitted {
  readonly nodes: readonly { readonly id: string; readonly title: string; readonly parent?: string; readonly files: readonly string[]; readonly contracts: readonly string[] }[];
}

const emitRoundTrip = (extra: Readonly<Record<string, string>>, leftOut: readonly string[]) => async (t: TestContext) => {
  const tree = treeVerb();
  assert.equal(tree.writes, undefined, "it declares no write");
  const folder = checkout(t, { ...EMIT_FILES, ...extra });
  await withLibrary(async (library) => {
    const story = await library.addStory({ title: "Tree fixture" });
    const alpha = await library.addCapability({ story: story.id, title: "1 · Alpha" });
    const gamma = await library.addCapability({ story: story.id, title: "2 · Gamma", parent: alpha.id }, { levels: [`${PACKAGE}/src/drafts`] });
    const epsilon = await library.addCapability({ story: story.id, title: "3 · Epsilon" });
    await library.addContract({ capability: alpha.id, title: "1.1 · Reads a page" });
    await library.addContract({ capability: alpha.id, title: "1.2 · Reads a queue" });
    await library.addContract({ capability: gamma.id, title: "2.1 · Writes a page" });
    const before = await library.latestChanges();
    const context: VerbContext = { folder, project: library.name, session: "s", library };

    const emitted = await tree.act({ story: story.id, emit: true }, context, WORDS);
    assert.equal(emitted.raw, true);
    const proposal = JSON.parse(emitted.text) as Emitted;
    const at = (file: string) => `${PACKAGE}/src/${file}`;
    const byId = (nodes: Emitted["nodes"]) => [...nodes].map((node) => ({ ...node, files: [...node.files].sort(), contracts: [...node.contracts].sort() })).sort((x, y) => x.id.localeCompare(y.id));
    assert.deepEqual(byId(proposal.nodes), byId([
      { id: alpha.id, title: "1 · Alpha", files: [at("a.ts")], contracts: ["1.1 · Reads a page", "1.2 · Reads a queue"] },
      { id: gamma.id, title: "2 · Gamma", parent: alpha.id, files: [at("c.ts")], contracts: ["2.1 · Writes a page"] },
      { id: epsilon.id, title: "3 · Epsilon", files: [at("e.ts")], contracts: [] },
    ]), "each capability with its id, title, parent when it has one, the source files placed on it and its contracts' titles");
    assert.equal(Object.hasOwn(proposal.nodes.find(({ id }) => id === alpha.id)!, "parent"), false, "a top-level capability carries no parent");

    const file = path.join(folder, "emitted.json");
    writeFileSync(file, emitted.text);
    const graded = async (proposed: boolean) => JSON.parse((await tree.act({ story: story.id, json: true, ...(proposed ? { tree: file } : {}) }, context, WORDS)).text) as Scorecard & { readings: { unplaced: string[]; pairs: { a: string; b: string; support: number }[] } };
    const [plain, back] = [await graded(false), await graded(true)];
    assert.deepEqual(back.nodes, plain.nodes, "the plan's own nodes");
    assert.deepEqual(back.readings.pairs, plain.readings.pairs, "the plan's own file owners: Alpha and Gamma changed together in five merges");
    assert.deepEqual(plain.readings.pairs.map(({ support }) => support), [5]);
    assert.deepEqual([...back.readings.unplaced].sort(), leftOut.map(at), "only the files the plan leaves unplaced");
    assert.deepEqual([...back.readings.unplaced].sort(), [...plain.readings.unplaced].sort());

    assert.deepEqual(await library.latestChanges(), before, "nothing written to the library");
  });
};

test("5.18 · storytree code-measures tree <story> --emit prints the plan's tree as a proposed tree file that grades back to the plan's own nodes and file owners, leaving no file unplaced when the plan places every one, and writes nothing", emitRoundTrip({}, []));

test("5.18 · the emitted tree file, graded back through --tree, leaves unplaced only the files the plan leaves unplaced", emitRoundTrip({ "u.ts": "export const u = 0;\n" }, ["u.ts"]));

test("5.1 · an unmapped plugin story's planned tree places its source files under factory/plugins/<plugin>/, and reads nothing under packages/ of that name", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, {}, {
    "factory/plugins/megaphone/package.json": '{ "name": "@ws/megaphone" }\n',
    "factory/plugins/megaphone/src/hail.ts": "export const hail = 1;\n",
    "factory/plugins/megaphone/src/hail.test.ts": 'import { test } from "node:test";\nimport { hail } from "./hail.js";\ntest("1.1 · hails", () => void hail);\n',
    "factory/plugins/megaphone/src/spare.ts": "export const spare = 2;\n",
    "packages/megaphone/src/decoy.ts": "export const decoy = 3;\n",
  });
  const story = { id: "story_d4d4d4d4d4d4", title: "Loud hailer", plugin: "megaphone", capabilities: [{ id: "capability_d4d4d4d4d4d4", title: "1 · Hailing", contracts: [] }] };
  const library = { projectTree: async () => ({ arcs: [], stories: [story] }) };
  const context = { folder, project: "p", session: "s", library } as unknown as VerbContext;

  const emitted = JSON.parse((await tree.act({ story: story.id, emit: true }, context, WORDS)).text) as Emitted;
  assert.deepEqual(emitted.nodes.map(({ id, files }) => [id, files]), [["capability_d4d4d4d4d4d4", ["factory/plugins/megaphone/src/hail.ts"]]]);
  const card = JSON.parse((await tree.act({ story: story.id, json: true }, context, WORDS)).text) as Scorecard & { readings: { unplaced: string[] } };
  assert.deepEqual(card.readings.unplaced, ["factory/plugins/megaphone/src/spare.ts"]);
});

test("5.19 · storytree code-measures tree <story> --tree <file> grades a moved file at its new folder path, not in the checkout, reading its imports, names and lines from the old path", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t, SPLIT_FILES);
  const proposal = path.join(folder, "proposal.json");
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  writeFileSync(proposal, JSON.stringify({
    nodes: [
      { id: "U", title: "Users", files: [at("use.ts"), at("a.ts"), at("c.ts"), at("e.ts")] },
      { id: "T", title: "Types", entry: at("door/types.ts"), files: [at("door/types.ts")] },
    ],
    moves: [{ from: at("types.ts"), to: at("door/types.ts") }],
  }));
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    const card = JSON.parse((await tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS)).text) as Scorecard & { readings: { deepModules?: DeepModules } };
    assert.deepEqual(card.readings.boundaries.map(({ from, to, types }) => [`${from}→${to}`, types]), [["U→T", ["Page", "Queue"]]]);
    assert.deepEqual(card.readings.unplaced, [], "the old path left the tree and the new path is taken");
    assert.deepEqual(card.readings.deepModules, {
      nodes: [
        { id: "U", entry: null, exported: 0, entryLines: 0, behindLines: 5 },
        { id: "T", entry: at("door/types.ts"), exported: 2, entryLines: 2, behindLines: 0 },
      ],
      summary: { nodes: 2, withEntry: 1, exported: 2, entryLines: 2, behindLines: 5 },
    }, "types.ts's two exported names and two code lines are read at door/types.ts");
  });
});

test("5.19 · a proposed tree file whose moves are not [{\"from\", \"to\"}, …] is refused as misuse, naming the list", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t);
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  const nodes = [{ id: "U", title: "Users", files: [at("a.ts"), at("c.ts"), at("e.ts")] }];
  const malformed = [
    { moves: [{ from: at("a.ts") }] },
    { moves: [{ from: at("a.ts"), to: 3 }] },
    { moves: [at("a.ts")] },
    { moves: { from: at("a.ts"), to: at("door/a.ts") } },
  ];
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    for (const [which, extra] of malformed.entries()) {
      const proposal = path.join(folder, `proposal-${which}.json`);
      writeFileSync(proposal, JSON.stringify({ nodes, ...extra }));
      await assert.rejects(tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS), (error: unknown) => {
        assert.ok(error instanceof VerbRefusal, `a refusal for ${JSON.stringify(extra)}, not ${String(error)}`);
        assert.equal(error.misuse, true, `misuse for ${JSON.stringify(extra)}`);
        assert.match(error.message, /moves/, `the malformed list is named for ${JSON.stringify(extra)}`);
        return true;
      });
    }
  });
});

test("5.19 · a --tree file moving a file that is no story file, or onto one that is, is refused, naming the path", async (t) => {
  const tree = treeVerb();
  const folder = checkout(t);
  const at = (file: string) => `${PACKAGE}/src/${file}`;
  const nodes = [{ id: "U", title: "Users", files: [at("a.ts"), at("c.ts"), at("e.ts")] }];
  const refused = [
    { moves: [{ from: at("nope.ts"), to: at("door/nope.ts") }], named: at("nope.ts") },
    { moves: [{ from: at("a.ts"), to: at("c.ts") }], named: at("c.ts") },
  ];
  await withLibrary(async (library) => {
    await library.addStory({ title: "Tree fixture" });
    const context: VerbContext = { folder, project: library.name, session: "s", library };
    for (const [which, { moves, named }] of refused.entries()) {
      const proposal = path.join(folder, `refused-${which}.json`);
      writeFileSync(proposal, JSON.stringify({ nodes, moves }));
      await assert.rejects(tree.act({ story: "Tree fixture", tree: proposal, json: true }, context, WORDS), (error: unknown) => {
        assert.ok(error instanceof VerbRefusal, `a refusal for ${JSON.stringify(moves)}, not ${String(error)}`);
        assert.ok(error.message.includes(named), `${named} is named: ${error.message}`);
        return true;
      });
    }
  });
});
