import assert from "node:assert/strict";
import { test } from "node:test";

import { connect, planGuidance, type Changes, type Library, type NodeHealth, type Storytree } from "@storytree/library";
// @ts-expect-error the project handle, which holds the connection pool
import type { Project } from "@storytree/library";
// @ts-expect-error a store: the only data actions, over a table
import type { Transactions } from "@storytree/library";
// @ts-expect-error the Postgres store
import type { PgTransactions } from "@storytree/library";
// @ts-expect-error the in-memory store
import type { MemoryTransactions } from "@storytree/library";
// @ts-expect-error the typed records, over a store
import type { SchemaRecords } from "@storytree/library";
// @ts-expect-error the work model, over the typed records
import type { WorkModel } from "@storytree/library";
// @ts-expect-error the knowledge layer, over the typed records
import type { Knowledge } from "@storytree/library";
// @ts-expect-error the health record, over the typed records
import type { HealthRecord } from "@storytree/library";
// @ts-expect-error a feedback note is Surface feedback's
import type { FeedbackNote } from "@storytree/library";
// @ts-expect-error a feedback route is Surface feedback's
import type { FeedbackRoute } from "@storytree/library";
// @ts-expect-error a pin note is Code map's
import type { PinNote } from "@storytree/library";

import { SCHEMA_VERSIONS } from "../../project/index.js";
import { assertIncreasing, at, healthRecord, surface, untyped, withoutSeq, withStorytree, type ErrorClass } from "../../testing/library-api.js";
import { testServerUrl, uniqueProjectName, withTestClient } from "../../testing/pg.js";

const LIBRARY_API = [
  "name",
  "identity",
  "factory",
  "markFactory",
  "recordFactory",
  "get",
  "list",
  "inherited",
  "factoryLibrary",
  "reach",
  "reachAll",
  "history",
  "addStory",
  "mapStories",
  "importPluginPlan",
  "createArc",
  "addCapability",
  "editStory",
  "editCapability",
  "addContract",
  "editContract",
  "addEdge",
  "editEdge",
  "dependsOn",
  "moveDependsOnToEdges",
  "editArc",
  "projectTree",
  "arcsFor",
  "anchor",
  "setAnchor",
  "prCutover",
  "setPrCutover",
  "addIncrement",
  "advanceIncrement",
  "closeIncrement",
  "correctIncrementClosure",
  "moveIncrement",
  "editIncrement",
  "pendChange",
  "pendChanges",
  "pendNew",
  "stalePending",
  "applyPending",
  "dropPending",
  "trimPending",
  "settleClosedPending",
  "openListing",
  "overtakenBy",
  "parkArc",
  "unparkArc",
  "arcView",
  "arcMessages",
  "arcViews",
  "boardArcs",
  "closedArcs",
  "addWait",
  "removeWait",
  "waitHolds",
  "addWaitFor",
  "removeWaitFor",
  "waitsFor",
  "holds",
  "workSurvey",
  "raiseQuestion",
  "settleQuestion",
  "questions",
  "heldOnQuestion",
  "checkQuestion",
  "renewQuestion",
  "editQuestion",
  "linkNamedEvidence",
  "moveQuestion",
  "lapsedQuestions",
  "predictQuestion",
  "questionPrediction",
  "scoreQuestion",
  "prepQuestion",
  "questionDeviation",
  "reportHealth",
  "recordVerified",
  "recordObserved",
  "recordVerifiedAll",
  "recordUnclaimed",
  "markVerifiedPending",
  "tellUntold",
  "investigateFlake",
  "health",
  "healthHistory",
  "recordHealthRun",
  "healthRuns",
  "pruneHealthRepeats",
  "healthWorklist",
  "functionDescriptions",
  "recordFunctionDescriptions",
  "embedTexts",
  "recordDecision",
  "setDecisionNumberFloor",
  "setProposed",
  "defineTerm",
  "writeKnowledge",
  "definitions",
  "editNote",
  "search",
  "searchEach",
  "rank",
  "rankAll",
  "findPhrase",
  "relatedNotes",
  "related",
  "relatedEach",
  "naming",
  "linkingIn",
  "linkingInAll",
  "frontCovers",
  "decision",
  "decisions",
  "composeStatement",
  "moveNarrowsToClauses",
  "supersessionPairs",
  "decisionLinkBacklog",
  "decisionLinkChanges",
  "pruneLink",
  "restoreLink",
  "archivedLinks",
  "refile",
  "retire",
  "inOneWrite",
  "retireQuestion",
  "retireQuestionByRule",
  "questionsRetiredByRule",
  "returnIncrement",
  "revert",
  "revertWrites",
  "writtenBy",
  "changesSince",
  "recordFyi",
  "unheardFyis",
  "fyisWith",
  "offeredFyis",
  "heldBackFyis",
  "nameFyiReason",
  "unplacedFyis",
  "fyisTouching",
  "markFyisHeard",
  "markFyisUnheard",
  "placeFyis",
  "createPluginRecord",
  "createStoryRecord",
  "editPluginRecord",
  "editStoryRecord",
  "pluginRecords",
  "removePluginRecords",
  "dormantKinds",
  "attachMedia",
  "media",
  "mediaFile",
  "counts",
  "latestChanges",
  "findByTitle",
  "decisionNumbered",
  "close",
];

const RUNTIME_EXPORTS = [
  "ANCHOR_ID",
  "BACKUPS_KEPT",
  "CONNECT_TIMEOUT_MS",
  "CONTRACT_DEFINITION",
  "CONTRACT_PLACEMENT",
  "CONTRACT_PROOFS",
  "ConnectionError",
  "DependencyLoopError",
  "LONG_CONTRACT_TITLE",
  "LifecycleError",
  "LinkLoopError",
  "MissingReferenceError",
  "MissingUpgradeError",
  "NEW_LINE",
  "NOT_VERIFIED",
  "NewerSchemaError",
  "NumberTakenError",
  "OWNER_TIME_ZONE",
  "ProjectGoneError",
  "ProjectNameError",
  "RestoreRefusedError",
  "RetireRefusedError",
  "SEED_CONNECTION",
  "STORE_LINK_DIRECTIONS",
  "SchemaError",
  "SupersessionLoopError",
  "UnknownTypeError",
  "WaitLoopError",
  "anchorGaps",
  "backUp",
  "beforeCutover",
  "connect",
  "connectionString",
  "explainConnectTimeout",
  "heldBack",
  "knowledgeGuidance",
  "listedNotice",
  "listedSaid",
  "newestSnapshot",
  "parseSchedule",
  "planGuidance",
  "planOf",
  "pluginSchema",
  "pullSaid",
  "readBackup",
  "readOnlyReason",
  "recordsOf",
  "referenceEdgesOf",
  "repairBackupPermissions",
  "reportContract",
  "setInstalledAppUpdate",
  "useStoryKinds",
  "wordAndWhy",
];

const UNCHECKED: NodeHealth = { reported: { state: "not-checked" }, verified: { state: "not-checked" } };

test("7.1 an agent's day against a real local Postgres: every step is visible where the next step expects it", async () => {
  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    const lib = await openEmptyProject(storytree, name);
    const plan = await planSignUp(lib);
    const checked = await reportThenVerify(lib, plan);
    const notes = await noteTheChoice(lib, plan.capability.id);

    const theDay = await lib.projectTree();
    const failing = { status: "unhealthy", why: { reason: "failing", mover: "agent", contracts: [plan.contract.id], since: checked.verified.at } };
    assert.deepEqual(theDay, planWith(plan.ids, checked.contractHealth, checked.rolledUp, failing));

    const day = await assertTheDaysChanges(lib, plan, checked, notes);
    await lib.close();
    await assert.rejects(lib.projectTree(), "a closed library is not read");

    await workTheNextDay(name, plan, theDay, day);
  });
});

interface SignUpIds {
  readonly story: string;
  readonly arc: string;
  readonly capability: string;
  readonly contract: string;
}

function planWith(ids: SignUpIds, contractHealth: NodeHealth, rolledUp: NodeHealth, word: object = { status: "proposed", why: { reason: "not built", mover: "agent", contracts: [] } }) {
  return {
    stories: [
      {
        id: ids.story,
        title: "Visitor can sign up",
        health: rolledUp,
        capabilities: [
          {
            id: ids.capability,
            title: "1 · Email form",
            dependsOn: [],
            proposed: true,
            health: rolledUp,
            contracts: [{ id: ids.contract, title: "1.1 · Rejects a bad email", health: contractHealth }],
            ...word,
          },
        ],
      },
    ],
    arcs: [{ id: ids.arc, title: "Launch v1", stories: [ids.story] }],
  };
}

async function openEmptyProject(storytree: Storytree, name: string): Promise<Library> {
  const lib = await storytree.openProject(name);
  assert.equal(lib.name, name);
  assert.ok((await storytree.listProjects()).includes(name), "the new project is listed");
  assert.deepEqual(await lib.projectTree(), { stories: [], arcs: [], unverified: true }, "its plan is empty, and nothing verifies it yet");
  assert.deepEqual(await lib.changesSince(0), { changes: [], cursor: 0 }, "and nothing has changed in it yet");
  return lib;
}

async function planSignUp(lib: Library) {
  const story = await lib.addStory({ title: "Visitor can sign up" });
  const arc = await lib.createArc({ title: "Launch v1", intent: "An intent", endState: "An end state", stories: [story.id] });
  assert.deepEqual(await lib.arcsFor(story.id), [arc], "the arc is found from its story");

  const capability = await lib.addCapability({ title: "Email form", story: story.id });
  const contract = await lib.addContract({ title: "Rejects a bad email", capability: capability.id });
  const ids: SignUpIds = { story: story.id, arc: arc.id, capability: capability.id, contract: contract.id };
  assert.deepEqual(await lib.projectTree(), { ...planWith(ids, UNCHECKED, UNCHECKED), unverified: true }, "the plan, nested, with nothing checked yet: nothing verifies the project");
  return { story, arc, capability, contract, ids };
}

type SignUp = Awaited<ReturnType<typeof planSignUp>>;

async function reportThenVerify(lib: Library, { story, capability, contract }: SignUp) {
  const reported = await lib.reportHealth(contract.id, "passing", { by: "agent" });
  const agentSays = { state: "passing" as const, by: "agent", at: reported.at };
  assert.deepEqual(await lib.health(contract.id), { reported: agentSays, verified: { state: "not-checked" } });
  assert.deepEqual(await lib.health(story.id), { reported: { state: "passing" }, verified: { state: "not-checked" } });

  const verified = await lib.recordVerified(contract.id, "failing", { by: "storytree" });
  const contractHealth: NodeHealth = { reported: agentSays, verified: { state: "failing", by: "storytree", at: verified.at } };
  const rolledUp: NodeHealth = { reported: { state: "passing" }, verified: { state: "failing" } };
  assert.deepEqual(await lib.health(contract.id), contractHealth);
  assert.deepEqual(await lib.health(capability.id), rolledUp);
  assert.deepEqual(await lib.health(story.id), rolledUp);
  assert.deepEqual(await lib.healthHistory(contract.id), [reported, verified], "both entries, with who wrote them and when");
  return { reported, verified, contractHealth, rolledUp };
}

async function noteTheChoice(lib: Library, capability: string) {
  const cover = await lib.recordDecision({ status: "accepted", title: "Send through Mailgun", text: "Its API is the simplest", frontCoverOf: capability });
  const memory = await lib.defineTerm({ term: "Delivery", meaning: "Mailgun needs a verified domain", links: [cover.id] });
  assert.deepEqual(await lib.frontCovers(capability), [cover]);
  assert.deepEqual(await lib.relatedNotes(cover.id), [memory]);
  assert.deepEqual(await lib.search("mailgun DOMAIN"), [memory]);
  assert.deepEqual(await lib.search("mailgun simplest"), [cover]);
  return { cover, memory };
}

async function assertTheDaysChanges(
  lib: Library,
  { story, arc, capability, contract }: SignUp,
  { reported, verified }: Awaited<ReturnType<typeof reportThenVerify>>,
  { cover, memory }: Awaited<ReturnType<typeof noteTheChoice>>,
): Promise<Changes> {
  const day = await lib.changesSince(0);
  const reportedColumn = at(day.changes, 4).recordId;
  const verifiedColumn = at(day.changes, 5).recordId;
  const red = at(await lib.unheardFyis(), 0);
  assert.deepEqual(withoutSeq(day.changes), [
    { recordId: story.id, type: "story", action: "created", record: story },
    { recordId: arc.id, type: "arc", action: "created", record: arc },
    { recordId: capability.id, type: "capability", action: "created", record: capability },
    { recordId: contract.id, type: "contract", action: "created", record: contract },
    {
      recordId: reportedColumn,
      type: "health",
      action: "created",
      record: healthRecord(reportedColumn, { node: contract.id, column: "reported", state: "passing", by: "agent" }, reported.at),
    },
    {
      recordId: verifiedColumn,
      type: "health",
      action: "created",
      record: healthRecord(verifiedColumn, { node: contract.id, column: "verified", state: "failing", by: "storytree" }, verified.at),
    },
    { recordId: red.id, type: "fyi", action: "created", record: red },
    { recordId: cover.id, type: "decision", action: "created", record: cover },
    { recordId: memory.id, type: "definition", action: "created", record: memory },
  ]);
  assert.notEqual(reportedColumn, verifiedColumn, "each column is its own record");
  assertIncreasing(day.changes);
  assert.equal(day.cursor, at(day.changes, 8).seq, "the cursor handed back is the last change's");
  assert.deepEqual(await lib.changesSince(day.cursor), { changes: [], cursor: day.cursor }, "and nothing came after it");
  return day;
}

async function workTheNextDay(name: string, { arc, contract }: SignUp, theDay: Awaited<ReturnType<Library["projectTree"]>>, day: Changes): Promise<void> {
  const tomorrow = await connect({ url: testServerUrl() });
  try {
    const again = await tomorrow.openProject(name);
    assert.deepEqual(await again.projectTree(), theDay);
    assert.deepEqual(await again.changesSince(0), day);

    const work = await again.addIncrement({ arc: arc.id, title: "Drop the check", objective: "Drop it", body: "Retire 1.1." });
    await again.advanceIncrement(work.id, "active");
    await again.pendChange(work.id, { record: contract.id, retire: "overtaken" });
    assert.deepEqual(await again.projectTree(), theDay);
    assert.deepEqual((await again.projectTree({ pendingOf: work.id })).stories[0]!.capabilities[0]!.contracts, []);
    assert.deepEqual(await again.stalePending(work.id), []);
    assert.deepEqual(await again.applyPending(work.id, "#12"), { applied: [contract.id] });
    assert.deepEqual((await again.projectTree()).stories[0]!.capabilities[0]!.contracts, []);
  } finally {
    await tomorrow.close();
  }
}

test("10.74 · planning guidance requires a Sonnet explorer's predicted capabilities or an explicit none-needed reason in storytree's own project, keeps other projects optional, and leaves actual claiming to the taking session", () => {
  const guidance = planGuidance.join("\n");
  const required = "In storytree's own project, queueing requires the queueing session to give the increment's text and contracts to the explorer subagent on Sonnet, then supply its predicted capabilities list or an explicit none-needed reason; other projects keep the list optional.";
  const taking = "The list is a prediction: the taking session claims what it actually needs, including capabilities discovered mid-work, and corrects the list with `edit_plan`";
  assert.ok(guidance.includes(required), guidance);
  assert.ok(guidance.includes(taking), guidance);
  assert.ok(!guidance.includes("its capabilities list left empty"), guidance);
});

test("38.1, 7.3 the package's public entry exports exactly the API and nothing else, and its internals cannot be imported through the package", async () => {
  const api: Record<string, unknown> = { ...(await import("@storytree/library")) };
  assert.deepEqual(Object.keys(api).sort(), RUNTIME_EXPORTS);
  assert.equal(api.connect, connect, "the entry's connect is the connect imported above");
  const errorClass = (exported: string): ErrorClass => {
    const value = api[exported];
    assert.ok(typeof value === "function" && value.prototype instanceof Error, `${exported} is an Error class`);
    return value as ErrorClass;
  };

  const name = uniqueProjectName();
  await withStorytree([name], async (storytree) => {
    assert.deepEqual(surface(storytree), ["close", "dropProject", "listProjects", "openProject", "ownDatabase", "projectIdentities", "restore", "snapshot", "snapshotPages"]);
    const lib = await storytree.openProject(name);
    assert.deepEqual(surface(lib), [...LIBRARY_API].sort());
    assert.deepEqual(await lib.inherited(), [], "a project with no factory inherits nothing");
    assert.equal(lib.factoryLibrary(), undefined, "nor has a factory's library to hand");
    for (const internal of ["pool", "transactions", "records", "work", "knowledge", "project", "server"]) {
      assert.equal(internal in lib, false, `a Library has no ${internal}`);
      assert.equal(internal in storytree, false, `the connection has no ${internal}`);
    }

    await assert.rejects(connect(untyped({ url: "postgres://127.0.0.1/postgres", address: "postgres://127.0.0.1/postgres" })), errorClass("ConnectionError"));
    await assert.rejects(storytree.openProject("Not A Project"), errorClass("ProjectNameError"));
    await assert.rejects(lib.addStory(untyped({ titel: "Visitor can sign up" })), errorClass("SchemaError"));
    await assert.rejects(lib.addCapability({ title: "Email form", story: "story_000000000000" }), errorClass("MissingReferenceError"));
    const story = await lib.addStory({ title: "Visitor can sign up" });
    const form = await lib.addCapability({ title: "Email form", story: story.id });
    const link = await lib.addCapability({ title: "Confirmation link", story: story.id, dependsOn: [form.id] });
    await assert.rejects(lib.editCapability(form.id, { dependsOn: [link.id] }), errorClass("DependencyLoopError"));
    await withTestClient(async (client) => {
      await client.query(
        `INSERT INTO record (id, type, version, fields, created_at, updated_at)
         VALUES ('story-future', 'story', ${SCHEMA_VERSIONS.story + 1}, '{"title": "From the future"}', now(), now())`,
      );
    }, `storytree_${name}`);
    await assert.rejects(lib.createStoryRecord(untyped("widget"), untyped({ title: "From elsewhere" })), errorClass("UnknownTypeError"));
    await assert.rejects(lib.projectTree(), errorClass("NewerSchemaError"));
  });

  for (const internal of [
    "@storytree/library/src/records/store/pg.ts",
    "@storytree/library/src/records/store/pg.js",
    "@storytree/library/src/project/open/storytree.ts",
    "@storytree/library/src/records/rules/records.ts",
    "@storytree/library/src/testing/pg.ts",
    "@storytree/library/src/index.ts",
    "@storytree/library/package.json",
  ]) {
    await assert.rejects(import(internal), { code: "ERR_PACKAGE_PATH_NOT_EXPORTED" }, internal);
  }
});
