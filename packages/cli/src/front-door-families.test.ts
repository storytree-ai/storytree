import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

import { useStoryKinds } from "@storytree/library";
import { frictionParts } from "@storytree/friction/closing";
import { RELEASE_FAMILIES } from "@storytree/app/updates/verbs";
import { APP_FAMILIES } from "@storytree/app/lifecycle/verbs";
import { SETTINGS_FAMILIES } from "@storytree/app/surfaces/verbs";
import { HEALTH_FAMILIES } from "@storytree/ci-health/verbs";
import { JOURNEY_FAMILIES } from "@storytree/app-setup/journey-events/verbs";
import { FEEDBACK_FAMILIES } from "@storytree/surface-feedback/verbs";
import { LAG_FAMILIES } from "@storytree/app/lag/verbs";
import { ERRORS_FAMILIES } from "@storytree/app/errors/verbs";
import { SESSION_FAMILIES } from "@storytree/session-management/verbs";
import { WORKSPACE_FAMILIES } from "@storytree/session-management/workspace-verbs";
import { FRICTION_FAMILIES } from "@storytree/friction/verbs";
import { PREP_FAMILIES } from "@storytree/arc-surface/question-prep/verbs";
import { SCHEDULE_FAMILIES } from "@storytree/session-management/schedules/verbs";
import { ACTIVITY_FAMILIES } from "@storytree/session-management/activity/verbs";
import { MEASURES_FAMILIES } from "@storytree/session-management/measures/verbs";
import { SETUP_FAMILIES } from "@storytree/app-setup/verbs";
import { PROCESSES_FAMILIES } from "@storytree/session-management/processes/verbs";
import { SERVICES_FAMILIES } from "@storytree/service-host/verbs";
import { ARC_FAMILIES } from "@storytree/arc-surface/verbs";
import { LIBRARY_FAMILIES } from "@storytree/library/commands";
import { MAP_FAMILIES } from "@storytree/map/verbs";
import { TWIN_FAMILIES } from "@storytree/map/twin-verbs";
import { PIN_FAMILIES } from "@storytree/map/pin-verbs";
import { PLUGIN_FAMILIES } from "@storytree/plugin-loader/verbs";
import { HARVEST_FAMILIES } from "@storytree/ci-harvest/verbs";
import { CODE_MEASURES_FAMILIES } from "@storytree/code-measures/verbs";
import { LEASES_FAMILIES } from "@storytree/leases/verbs";
import { POOL_FAMILIES } from "@storytree/agent-pool/verbs";
import { USAGE_FAMILIES } from "@storytree/plan-usage/usage";
import { workRecords } from "@storytree/work-records";
import type { Reading } from "./usage/reading.js";

import type { Family } from "./door/door.js";
import { familiesIn, inOrder } from "./door/families.js";
import unbundled from "./parts/verbs.js";
import { BuiltCommand, inWorld } from "./testing/cli.js";

const command = new BuiltCommand();
const DECLARED = [...LIBRARY_FAMILIES, ...APP_FAMILIES, ...SETTINGS_FAMILIES, ...RELEASE_FAMILIES, ...HEALTH_FAMILIES, ...ARC_FAMILIES, ...FRICTION_FAMILIES, ...SETUP_FAMILIES, ...PROCESSES_FAMILIES, ...SERVICES_FAMILIES, ...SCHEDULE_FAMILIES, ...PREP_FAMILIES, ...ACTIVITY_FAMILIES, ...MEASURES_FAMILIES, ...SESSION_FAMILIES, ...WORKSPACE_FAMILIES, ...LAG_FAMILIES, ...ERRORS_FAMILIES, ...JOURNEY_FAMILIES, ...MAP_FAMILIES, ...TWIN_FAMILIES, ...PIN_FAMILIES, ...FEEDBACK_FAMILIES, ...PLUGIN_FAMILIES, ...HARVEST_FAMILIES, ...CODE_MEASURES_FAMILIES, ...POOL_FAMILIES, ...LEASES_FAMILIES, ...USAGE_FAMILIES];
const DAY_MS = 24 * 60 * 60 * 1000;

before(() => command.build());
after(() => command.remove());

test("10.17 storytree doors prints the front-door reading: every command walked from the door's own table and every tool the tool server serves, with its consumers and calls, those with none at zero, and the misses", async () => {
  await inWorld(command, async (world) => {
    const session = { CLAUDE_CODE_SESSION_ID: "doors-1" };
    assert.equal((await world.run(["library", "search", "Mailer"], session)).code, 0);
    assert.equal((await world.run(["arc", "increment", "get", "x"], session)).code, 2);

    const read = await world.run(["doors", "--json"]);
    assert.equal(read.code, 0, read.stderr);
    const { short, long } = JSON.parse(read.stdout) as { short: Reading; long: Reading };
    assert.equal(Date.parse(short.until) - Date.parse(short.since), 7 * DAY_MS, "the short window is a week by default");
    assert.equal(Date.parse(long.until) - Date.parse(long.since), 28 * DAY_MS, "and the long one four");
    const of = (verb: string) => short.surfaces.find((surface) => surface.verb === verb);
    const both = ["agent", "user"];
    const { baseSet: searchBaseSet, ...searchSurface } = of("storytree library search") ?? {};
    assert.deepEqual(searchSurface, { door: "command", verb: "storytree library search", declared: true, consumers: both, judged: false, calls: 1, sessions: 1 });
    assert.ok([
      "process_2fba4f97e275 · Keeping owner actions current",
      "process_529c2dd67bbf · Pre-merge librarian pass",
      "process_693209c6a91a · Library edit ceremony",
      "process_811f4df227bc · Sweeping voice notes",
    ].includes(searchBaseSet ?? ""), `library search's base-set reason is a standing process that names it: ${searchBaseSet}`);
    assert.deepEqual(of("storytree noticeboard"), { door: "command", verb: "storytree noticeboard", declared: true, consumers: both, judged: false, calls: 0, sessions: 0 }, "a family's bare command is declared");
    assert.deepEqual(of("check_setup"), { door: "tool", verb: "check_setup", declared: true, consumers: both, judged: false, calls: 0, sessions: 0 });
    assert.deepEqual(of("storytree settings show")?.consumers, ["user"], "a settings verb is a person's");
    assert.deepEqual(of("storytree auth list")?.consumers, ["user"], "a kept family's verb declares its own");
    assert.deepEqual(of("storytree session close-out")?.consumers, ["agent"], "an agent-only verb is an agent's");
    assert.deepEqual(of("storytree feedback show"), { door: "command", verb: "storytree feedback show", declared: true, consumers: ["agent"], baseSet: "process_49535f785dc6 · Routing feedback notes, step 2", judged: false, calls: 0, sessions: 0 }, "the real declaration reaches the reading with its base-set reason");
    assert.deepEqual(of("close_out")?.consumers, ["agent"], "a tool mounted from a declared verb carries its consumers");
    assert.deepEqual(of("make_workspace")?.consumers, ["agent"], "a tool the server defines declares its own");
    assert.deepEqual(of("set_up_project")?.consumers, ["user"], "setting up a project is a person's");
    assert.deepEqual(short.misses, [{ door: "command", where: "storytree arc increment", word: "get", named: "storytree library read", count: 1 }]);

    const printed = await world.run(["doors", "--days", "2", "--trend", "14"]);
    assert.equal(printed.code, 0, printed.stderr);
    assert.match(printed.stdout, /\(2 days\), with the 14 days/);
    assert.match(printed.stdout, /storytree arc increment get\s+1\s+1\s+→ storytree library read/);
    const closeOutRow = printed.stdout.split("\n").find((line) => line.trimStart().startsWith("storytree session close-out "));
    assert.match(closeOutRow ?? "", /storytree session close-out\s+agent\s+0\s+0\s+0\s+0\s+not judged: /, printed.stdout);
    assert.ok([
      "process_04f988e3237f · Preparing the owner's open questions",
      "process_0967b1a1d3cb · Merge ceremony",
      "process_19b0741af17c · Open questions",
    ].some((reason) => closeOutRow?.endsWith(`not judged: ${reason}`)), `session close-out's base-set reason is a standing process that names it: ${closeOutRow}`);
    assert.match(printed.stdout, /storytree settings show\s+user\s+0\s+0\s+0\s+0\s+not judged/, "a person's is not judged");
    assert.equal((await world.run(["doors", "--days", "0"])).code, 2, "a window of no days is refused");
  });
});

test("app 5.14 · storytree lag prints Lag in real use's report over the lag readings kept in the storytree home", async () => {
  await inWorld(command, async (world) => {
    const empty = await world.run(["lag"]);
    assert.equal(empty.code, 0, empty.stderr);
    assert.match(empty.stdout, /No lag readings in the last 7 days in .*lag-readings\.jsonl/);

    const at = new Date().toISOString();
    const reading = (settled: number) => JSON.stringify({ at, version: "0.3.42", name: "open-island", response: 48, longFrames: 1, longestFrame: 212, settled, progress: false, size: 14 });
    writeFileSync(path.join(world.home, "lag-readings.jsonl"), `${reading(240)}\n${reading(1800)}\n`);
    const printed = await world.run(["lag"]);
    assert.equal(printed.code, 0, printed.stderr);
    assert.match(printed.stdout, /^open-island\s+2\s+48 \/ 48 \/ 48\s+212 \/ 212 \/ 212\s+240 \/ 1800 \/ 1800\s+100 \/ 50 \/ 1000\s+frame, settled$/m);
    assert.match(printed.stdout, /open-island has fewer than 10 readings/);
  });
});

test("1.21 · `storytree` mounts the families its story packages' manifests declare, in its bundle and run unbundled, each at the place it declares: the library's library 1st, CI health's health 18th, the arc surface's arc and question 2nd and 3rd, the library core's adr 4th with its guesses, Session management's friction and resteer 13th and 14th, Surface feedback's feedback after them, the app setup's doctor 8th and setup, project and import 20th to 22nd, Processes' processes 24th, Code map's map, affected and twins 16th to 18th, Session management's workspace among the rest, its bare name making a workspace, each listed in ascending order of its place, so a family at an unused or fractional place moves no other", async () => {
  await inWorld(command, async (world) => {
    const listed = await world.run([]);
    assert.equal(listed.code, 0, listed.stderr);
    const names = [...listed.stdout.split("Families:")[1]!.split("next:")[0]!.matchAll(/^  ([\w-]+) /gm)].map((line) => line[1]);
    assert.deepEqual(names, familiesIn(world.home).map((family) => family.name), "the bundle lists the families in the order run unbundled under the same factory");
    const declaredNames = new Set(DECLARED.map((family) => family.name));
    assert.deepEqual(names.filter((name) => declaredNames.has(name)), [...new Set([...DECLARED].sort((a, b) => a.order - b.order).map((family) => family.name))], "the declared families in ascending order of their places, one family two parts declare under one name listed once");
    const at = (name: string, order: number) => ({ order, family: { name } as Family });
    assert.deepEqual(inOrder([at("library", 1), at("doors", 6), at("arc", 2), at("new", 6.5), at("late", 40)]).map((family) => family.name), ["library", "arc", "doors", "new", "late"], "a family at an unused or fractional place moves no other");

    const quit = await world.run(["app", "quit", "extra"]);
    assert.equal(quit.code, 2, quit.stderr);
    assert.match(quit.stderr, /^this takes no words\nusage: storytree app quit$/m, "the app's declared quit refuses a word it does not take");
    const verbs = await world.run(["machine"]);
    assert.match(verbs.stdout, /^  storytree machine this$/m, verbs.stdout + verbs.stderr);
    const guessed = await world.run(["adr", "read", "ADR-0001"]);
    assert.match(guessed.stderr, /storytree adr pull <decision>/, guessed.stdout + guessed.stderr);
    const health = await world.run(["health"]);
    assert.match(health.stdout, /^  storytree health worklist$/m, health.stdout + health.stderr);
    const workspace = await world.run(["workspace", "--help"]);
    assert.match(workspace.stdout, /^storytree workspace: prepare or attach a workspace.*\n\n  storytree workspace <increment\|capability> --reason <text> \[--despite-open-pulls\] \[--despite-local-branches\] \[--new-worktree\]\n/, workspace.stdout + workspace.stderr);
    assert.match(workspace.stdout, /^  storytree workspace attach <increment\|capability> \[--folder <directory>\] \[--ref <commit> --name <name>\] --reason <text>$/m);
    const bare = await world.run(["workspace", "increment_none"]);
    assert.equal(bare.code, 2, bare.stderr);
    assert.match(bare.stderr, /^this needs --reason.*\nusage: storytree workspace <increment\|capability> --reason <text>/, "its bare name runs the declared verb");
  });
  assert.equal(import.meta.resolve("#parts/verbs"), new URL("./parts/verbs.ts", import.meta.url).href, "the command line's #parts/verbs is its composing module");
  assert.deepEqual(new Set(unbundled.parts), new Set(DECLARED));
});

test("library 1.64 · each record kind the command line is handed names, as its declaring file, the source file that declares it", async () => {
  const { default: storyKinds } = await import("#parts/storyKinds");
  const named = (file: string | undefined): string | undefined => (file === undefined ? undefined : fileURLToPath(file).split(path.sep).join("/").replace(/^.*\/packages\//, ""));
  assert.deepEqual(
    Object.fromEntries(storyKinds.parts.flatMap((part) => ("kind" in part ? [[part.kind, named(part.declaredIn)]] : []))),
    {
      "pool-policy": "agent-pool/src/policy.mjs",
      escape: "ci-harvest/src/kind.ts",
      drill: "ci-harvest/src/drill.ts",
      measure: "code-measures/src/kind.ts",
      friction: "friction/src/kind.ts",
      resteer: "friction/src/kind.ts",
      pin: "map/src/pins/kind.ts",
      feedback: "surface-feedback/src/record/kind.ts",
    },
  );
});

test("1.52 · the command line's #parts/storyKinds is its composing module, gives exactly the record kinds its story dependencies declare under storyKinds: pool-policy, from Agent pool, escape and drill, from CI harvest, measure, from Code measures, friction and resteer, from Friction, pin, from Code map, and feedback, from Surface feedback, and hands Friction's closing step through useStoryKinds", async (t) => {
  assert.equal(import.meta.resolve("#parts/storyKinds"), new URL("./parts/story-kinds.ts", import.meta.url).href);
  const { default: storyKinds } = await import("#parts/storyKinds");
  const recordKinds = storyKinds.parts.flatMap((part, index) => "kind" in part ? [{ kind: part.kind, owner: storyKinds.owners[index] }] : []);
  assert.deepEqual(
    [recordKinds.map((part) => part.kind), recordKinds.map((part) => part.owner)],
    [["pool-policy", "escape", "drill", "measure", "friction", "resteer", "pin", "feedback"], ["agent-pool", "ci-harvest", "ci-harvest", "code-measures", "friction", "friction", "map", "surface-feedback"]],
  );
  const frictionClosing = frictionParts.find((part) => "remedies" in part)!;
  const closing = storyKinds.parts.flatMap((part, index) => part === frictionClosing ? [{ part, owner: storyKinds.owners[index] }] : []);
  assert.deepEqual(closing, [{ part: frictionClosing, owner: "friction" }], "the closing step is composed once, as Friction's");
  const handed = storyKinds.parts.flatMap((part, index) => frictionParts.includes(part as never) ? [storyKinds.owners[index]] : []);
  assert.deepEqual(handed, frictionParts.map(() => "friction"), "every part Friction hands, its two kinds and its closing step, is composed once, as its own");
  t.after(useStoryKinds(storyKinds.parts));
  await inWorld(command, async (world) => {
    const library = await world.library();
    const arc = await workRecords(library).createArc({ title: "Launch", intent: "Ship sign-up", endState: "Visitors can sign up" });
    const remedy = await library.writeKnowledge("friction", { title: "The seed refused", description: "One line", statement: "It refused", evidence: "`pnpm seed` exit code 1", impact: "The seed waits" });
    const fix = await workRecords(library).addIncrement({ arc: arc.id, title: "Fix the seed", objective: "Fix it", body: "Red then green", remedies: [remedy.id] });
    await workRecords(library).closeIncrement(fix.id, { pr: "#1", disposition: "landed" });
    const fields = (await library.get(remedy.id))?.fields as { state?: unknown; dischargedBy?: unknown };
    assert.deepEqual([fields.state, fields.dischargedBy], ["resolved", "#1"], "the composed closing step was handed before the project opened");
  });
});
