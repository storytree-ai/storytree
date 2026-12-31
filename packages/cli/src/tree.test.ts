import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { contractHealth } from "@storytree/contract-health";
import { connect } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

import { BuiltCommand, dropTestProjects, inWorld, testServerUrl, uniqueProjectName } from "./testing/cli.js";

const command = new BuiltCommand();

before(() => command.build());
after(() => command.remove());

test("10.1 a story with capabilities and a contract prints in order with stored titles and \"agent says passing\"", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ title: "4 · Email form", story: story.id });
    const earlierNumber = await library.addCapability({ title: "1 · Visitor details", story: story.id });
    const thankYou = await library.addCapability({ title: "Thank-you page", story: story.id });
    const unnumbered = await library.editCapability(thankYou.id, { title: "Thank-you page" });
    assert.ok(unnumbered);
    const contract = await library.addContract({ title: "Rejects an email with no @", capability: capability.id });
    await contractHealth(library).reportHealth(contract.id, "passing", { by: "agent" });

    const ran = await world.run(["tree"]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const at = (text: string): number => lines.findIndex((line) => line.includes(text));
    assert.ok(at("Visitor can sign up") >= 0, ran.stdout);
    assert.ok(at("Visitor can sign up") < at("Email form"), ran.stdout);
    assert.ok(at("Email form") < at("Rejects an email with no @"), ran.stdout);
    assert.match(lines[at("Rejects an email with no @")]!, /agent says passing/);
    for (const each of [capability, earlierNumber, unnumbered]) {
      const line = lines.find((line) => line.includes(`[${each.id}]`));
      assert.equal(line?.split(`[${each.id}]`)[0], `  ${each.fields.title}  `, ran.stdout);
    }
  });
});

test("10.2 an unknown story says so", async () => {
  await inWorld(command, async (world) => {
    await (await world.library()).addStory({ title: "Visitor can sign up" });

    const ran = await world.run(["tree", "story_nosuchstory"]);

    assert.equal(ran.code, 1);
    assert.match(ran.stderr, /no story "story_nosuchstory"/);
  });
});

test("10.3 `capability built` switches a capability's proposed flag off, `capability proposed` back on, each with its writer; an unknown capability says so", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ title: "Email form", story: story.id });

    const built = await world.run(["capability", "built", capability.id, "--project", world.project]);
    assert.equal(built.code, 0, built.stderr);
    assert.match(built.stdout, /no longer proposed/);
    assert.equal(((await library.get(capability.id))?.fields as { proposed?: boolean } | undefined)?.proposed, false);
    assert.match((await library.history({ id: capability.id })).at(-1)?.actor ?? "", /^person:/, "the switch carries its writer");

    const again = await world.run(["capability", "proposed", capability.id, "--project", world.project]);
    assert.equal(again.code, 0, again.stderr);
    assert.equal(((await library.get(capability.id))?.fields as { proposed?: boolean } | undefined)?.proposed, true);

    const unknown = await world.run(["capability", "built", "capability_000000000000", "--project", world.project]);
    assert.equal(unknown.code, 1);
    assert.match(unknown.stderr, /no capability "capability_000000000000"/);
  });
});

test("10.20 · tree, contract and capability commands given a part the plan does not hold are refused naming the project searched", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    await library.addStory({ title: "Visitor can sign up" });
    const other = uniqueProjectName();
    const server = await connect({ url: testServerUrl() });
    try {
      await library.markFactory();
      await (await server.openProject(other)).recordFactory(world.project);
      const capability = "capability_000000000000";
      const cases: [string[], string][] = [
        [["tree", "No such story"], `no story "No such story" in project "${world.project}"`],
        [["contract", "list", "No such story"], `no story or capability "No such story" in project "${world.project}"`],
        [["contract", "show", "contract_000000000000"], `no contract "contract_000000000000" in project "${world.project}"`],
        [["capability", "built", capability, "--project", world.project], `no capability "${capability}" in project "${world.project}"`],
        [["capability", "proposed", capability, "--project", other], `no capability "${capability}" in project "${other}"`],
      ];

      const said: [string, number | null, string][] = [];
      for (const [args] of cases) {
        const ran = await world.run(args);
        said.push([args.join(" "), ran.code, ran.stderr.split(/\r?\n/)[0]!]);
      }

      assert.deepEqual(said, cases.map(([args, message]) => [args.join(" "), 1, message]));
    } finally {
      try {
        await server.close();
      } finally {
        await dropTestProjects([other]);
      }
    }
  });
});

test("10.4 each capability's line gives its word, and for one not healthy its reason, who moves it and the contracts carrying it", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const proposed = await library.addCapability({ title: "Password rules", story: story.id });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const good = await library.addContract({ title: "1.1 · Rejects an email with no @", capability: form.id });
    await library.addContract({ title: "1.2 · Accepts a plus address", capability: form.id });
    const owner = await library.addContract({ title: "1.3 · Sends through the real mail service", capability: form.id });
    const done = await library.addCapability({ title: "Thank-you page", story: story.id });
    const shown = await library.addContract({ title: "2.1 · Says thank you", capability: done.id });
    for (const built of [form, done]) await library.setProposed(built.id, false);
    await contractHealth(library).recordVerified(good.id, "passing");
    await contractHealth(library).recordVerified(owner.id, "not-checked", { skip: "owner" });
    await contractHealth(library).recordVerified(shown.id, "passing");

    const ran = await world.run(["tree"]);

    assert.equal(ran.code, 0, ran.stderr);
    const line = (text: string): string => ran.stdout.split(/\r?\n/).find((each) => each.includes(`[`) && each.includes(text) && !each.trimStart().startsWith("-")) ?? "";
    assert.match(line("Password rules"), /proposed — not built, the agent's to move/);
    assert.match(line("Email form"), /untested — no test names it, the agent's to move: 1\.2$/);
    assert.match(line("Thank-you page"), /healthy$/);
  });
});

test("10.6 in a project whose health nothing verifies, each part gives the agent's report alone, and a built capability says storytree does not check this project's tests yet", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const check = await library.addContract({ title: "1.1 · Rejects an email with no @", capability: form.id });
    await library.setProposed(form.id, false);
    await contractHealth(library).reportHealth(check.id, "passing", { by: "agent" });

    const ran = await world.run(["tree"]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const line = (text: string): string => lines.find((each) => each.includes(text)) ?? "";
    assert.match(line("Visitor can sign up"), /agent says passing$/);
    assert.match(line("Email form"), /agent says passing; storytree does not check this project's tests yet$/);
    assert.match(line("Rejects an email"), /agent says passing$/);
    assert.doesNotMatch(ran.stdout, /untested|no test names it|to move|verified/);
  });
});

test("10.8 an imported story's line says it is imported, here before storytree and assumed to be working, with no health of its own; a capability planned on it keeps its own", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const { added: [shop] } = await library.mapStories("/code/shop", [{ package: ".", title: "shop", folders: ["."] }]);
    const capability = await library.addCapability({ title: "Checkout", story: shop!.id, covers: ["checkout"] });

    const ran = await world.run(["tree"]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const line = (id: string): string => lines.find((each) => each.includes(`[${id}]`)) ?? "";
    assert.match(line(shop!.id), /\]  imported: here before storytree, and assumed to be working$/, ran.stdout);
    assert.doesNotMatch(line(shop!.id), /agent says|verified/);
    assert.match(line(capability.id), /agent says not checked/, ran.stdout);
  });
});

test("10.13 each story's next line gives the numbers its capabilities take, ascending, and how many are unnumbered", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    for (const title of ["11 · Workspace", "2 · Email form", "10 · Plan view"]) await library.addCapability({ title, story: story.id });
    const thankYou = await library.addCapability({ title: "Thank-you page", story: story.id });
    assert.ok(await library.editCapability(thankYou.id, { title: "Thank-you page" }));
    const empty = await library.addStory({ title: "Nothing planned" });

    const ran = await world.run(["tree"]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const at = lines.findIndex((line) => line.includes(`[${story.id}]`));
    assert.equal(lines[at + 1], "  capability numbers taken: 2, 10, 11 · 1 unnumbered", ran.stdout);
    const none = lines.findIndex((line) => line.includes(`[${empty.id}]`));
    assert.doesNotMatch(lines[none + 1] ?? "", /numbers taken/, ran.stdout);
  });
});

test("ci-health 3.31 `storytree health worklist` prints the oldest three capabilities on the health worklist, each with its word, reason, who moves it, the contracts carrying it and since when, and a failing one its verified note, and how many more wait; with none it says nothing waits; one a test run in progress will record is held back and counted", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const none = await world.run(["health", "worklist"]);
    assert.equal(none.code, 0, none.stderr);
    assert.match(none.stdout, /nothing waits/i);

    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const check = await library.addContract({ title: "1.1 · Rejects an email with no @", capability: form.id });
    await library.setProposed(form.id, false);
    await contractHealth(library).recordVerified(check.id, "failing", { by: "storytree test run on CI", note: "0/1 tests passed; first failure: ENOENT: no such file or directory, at commit 6c38737" });
    let previous = form.createdAt;
    for (const title of ["Password rules", "Thank-you page", "Welcome email"]) {
      await waitUntil(() => Date.now() > Date.parse(previous), 5_000, `the clock to pass ${previous}`);
      previous = (await library.addCapability({ title, story: story.id })).createdAt;
    }

    const ran = await world.run(["health", "worklist"]);

    assert.equal(ran.code, 0, ran.stderr);
    const lines = ran.stdout.split(/\r?\n/);
    const at = (text: string): number => lines.findIndex((line) => line.includes(text));
    assert.match(lines[at("Email form")]!, new RegExp(`unhealthy — failing, the agent's to move: ${check.id}.*since \\d{4}-\\d{2}-\\d{2}`));
    assert.ok(at("Email form") < at("Password rules") && at("Password rules") < at("Thank-you page"), ran.stdout);
    assert.match(lines[at("Email form")]!, /since \d{4}-\d{2}-\d{2}; its verified note: 0\/1 tests passed; first failure: ENOENT: no such file or directory, at commit 6c38737$/, "a failing one says why");
    assert.match(lines[at("Password rules")]!, /proposed — not built, the agent's to move; since \d{4}-\d{2}-\d{2}$/, "another reason quotes no note");
    assert.equal(at("Welcome email"), -1, ran.stdout);
    assert.match(ran.stdout, /1 more wait/);

    await contractHealth(library).markVerifiedPending(check.id, { by: "storytree test run on CI", note: "a test run at commit abc123 is recording it" });
    const held = await world.run(["health", "worklist"]);
    assert.equal(held.code, 0, held.stderr);
    assert.ok(!held.stdout.includes(form.id), held.stdout);
    assert.match(held.stdout, /Welcome email/, "the slot it left is filled");
    assert.match(held.stdout, /1 held back.*a test run at commit abc123 is recording it/);
    assert.doesNotMatch(held.stdout, /more wait/);
  });
});

test("10.9 `storytree plan` prints what the show_plan tool answers: each story, capability and contract with its health, and the arcs; a window it cannot read is refused as the tool refuses it", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    const check = await library.addContract({ title: "1.1 · Rejects an email with no @", capability: form.id });
    await contractHealth(library).reportHealth(check.id, "passing", { by: "agent" });
    const arc = await workRecords(library).createArc({ title: "Sign-up works", intent: "Visitors can sign up", endState: "The form sends its email" });

    const ran = await world.run(["plan"]);

    assert.equal(ran.code, 0, ran.stderr);
    assert.deepEqual(ran.stdout.trimEnd().split(/\r?\n/), [
      "The project has no anchor yet (project-anchor): say what it is and who it is for with edit_plan.",
      `Story "Visitor can sign up" (${story.id}): reported passing, verified not checked`,
      `  Capability "${form.fields.title}" (${form.id}): reported passing, verified not checked; proposed — not built, the agent's to move; nobody holds it`,
      "    No description yet: say what it is for with edit_plan.",
      "    No decision on its shelf yet: record its founding decision with write_note.",
      `    Contract "1.1 · Rejects an email with no @" (${check.id}): reported passing, verified not checked; how it is proved is not chosen yet`,
      `Arc "Sign-up works" (${arc.id}) grows no stories yet`,
      "No sessions yet.",
    ]);

    const wrong = await world.run(["plan", "--closed", "week", "--from", "2026-10-01"]);
    assert.equal(wrong.code, 1, wrong.stdout);
    assert.match(wrong.stderr, /Give closed, or from and to, not both\./);
  });
});

test("10.10 `storytree show`, the word agents reach for by the show_plan tool, prints the plan as `storytree plan` does; given a record's id it names `storytree library read <id>` and `storytree arc show <arc>`", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    await workRecords(library).createArc({ title: "Sign-up works", intent: "Visitors can sign up", endState: "The form sends its email" });

    const shown = await world.run(["show"]);
    const planned = await world.run(["plan"]);
    assert.equal(shown.code, 0, shown.stderr);
    assert.equal(shown.stdout, planned.stdout);

    const one = await world.run(["show", "contract_6cb815863354"]);
    assert.equal(one.code, 2, one.stdout);
    assert.match(one.stderr, /storytree library read contract_6cb815863354/);
    assert.match(one.stderr, /storytree arc show <arc>/);
  });
});

test("10.11 `storytree contract show <contract>` prints one contract with its reported and verified health, each with who wrote it, when and its note; `contract list` lists a story's or a capability's contracts under their capabilities, offering no `storytree contract show` as a next step (friction_7a43fd06734d); `contract health` and `contract new` run the commands for those jobs; an id naming no contract says so", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ title: "4 · Email form", story: story.id });
    const contract = await library.addContract({ title: "4.1 · Rejects an email with no @", capability: capability.id, description: "A typed address with no @ is refused before it is sent." });
    await contractHealth(library).reportHealth(contract.id, "passing", { by: "agent", note: "ran it here" });
    await contractHealth(library).recordVerified(contract.id, "failing", { by: "storytree", note: "CI run 12" });

    const shown = await world.run(["contract", "show", contract.id]);
    assert.equal(shown.code, 0, shown.stderr);
    const lines = shown.stdout.split(/\r?\n/);
    assert.match(lines[0]!, new RegExp(`^4\\.1 · Rejects an email with no @  \\[${contract.id}\\]`), shown.stdout);
    assert.ok(lines.some((line) => line.includes(`4 · Email form  [${capability.id}]`)), shown.stdout);
    assert.ok(lines.some((line) => line.includes("A typed address with no @ is refused before it is sent.")), shown.stdout);
    assert.match(shown.stdout, /reported: passing, by agent, \d{4}-\d\d-\d\dT[^ ]+: ran it here/);
    assert.match(shown.stdout, /verified: failing, by storytree, \d{4}-\d\d-\d\dT[^ ]+: CI run 12/);

    const health = await world.run(["contract", "health", contract.id]);
    assert.equal(health.code, 0, health.stderr);
    assert.match(health.stdout, /^storytree contract health is storytree contract show\n/);
    assert.match(health.stdout, /verified: failing/);

    const planned = await world.run(["contract", "new", "--capability", capability.id, "--title", "4.2 · Accepts a plus address", "--project", world.project]);
    assert.equal(planned.code, 0, planned.stderr);
    assert.match(planned.stdout, /^storytree contract new is storytree library new contract\n/);
    const made = (await library.list("contract")).find((each) => each.fields.title === "4.2 · Accepts a plus address");
    assert.equal(made?.fields.capability, capability.id);

    const other = await library.addCapability({ title: "5 · Welcome page", story: story.id });
    for (const named of [story.id, "Visitor can sign up", capability.id]) {
      const listed = await world.run(["contract", "list", named]);
      assert.equal(listed.code, 0, listed.stderr);
      const rows = listed.stdout.split(/\r?\n/);
      assert.equal(rows[0], `4 · Email form  [${capability.id}]`, listed.stdout);
      assert.match(rows[1]!, new RegExp(`^  - 4\\.1 · Rejects an email with no @  \\[${contract.id}\\]  agent says passing · storytree verified failing$`));
      assert.match(rows[2]!, new RegExp(`^  - 4\\.2 · Accepts a plus address  \\[${made!.id}\\]`));
      assert.equal(listed.stdout.includes(other.id), named !== capability.id, listed.stdout);
      assert.doesNotMatch(listed.stdout, /storytree contract show/, listed.stdout);
    }
    const nowhere = await world.run(["contract", "list", "No such story"]);
    assert.equal(nowhere.code, 1);
    assert.match(nowhere.stderr, new RegExp(`no story or capability "No such story" in project "${world.project}"`));

    const unchecked = await world.run(["contract", "show", made!.id]);
    assert.match(unchecked.stdout, /reported: not checked/);
    assert.match(unchecked.stdout, /verified: not checked/);

    for (const id of ["contract_000000000000", capability.id]) {
      const unknown = await world.run(["contract", "show", id]);
      assert.equal(unknown.code, 1);
      assert.match(unknown.stderr, new RegExp(`no contract "${id}" in project "${world.project}"`));
    }
  });
});

test("10.12 `storytree contract report <contract> --result red|green [--note <text|@file>]` records what the report tool records: the contract's reported health, failing or passing, by the shell's harness and session, with the note; the verified column is untouched; a story, a capability, an unknown id or a result other than red or green is refused and writes nothing; its answer offers no `storytree contract show` as a next step (friction_7a43fd06734d); `contract --help` lists it", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ title: "4 · Email form", story: story.id });
    const contract = await library.addContract({ title: "4.1 · Rejects an email with no @", capability: capability.id });
    const session = { CLAUDE_CODE_SESSION_ID: "claude-1" };

    const red = await world.run(["contract", "report", contract.id, "--result", "red", "--note", "written, fails on the missing check", "--project", world.project], session);
    assert.equal(red.code, 0, red.stderr);
    assert.ok(red.stdout.startsWith(`Reported "4.1 · Rejects an email with no @" (${contract.id}) red: your report`), red.stdout);
    assert.doesNotMatch(red.stdout, /storytree contract show/, red.stdout);
    let health = await contractHealth(library).health(contract.id);
    assert.deepEqual([health.reported.state, health.reported.by, health.reported.note, health.verified.state], ["failing", "claude-code claude-1", "written, fails on the missing check", "not-checked"]);

    const green = await world.run(["contract", "report", contract.id, "--result", "green", "--project", world.project], session);
    assert.equal(green.code, 0, green.stderr);
    assert.ok(green.stdout.startsWith(`Reported "4.1 · Rejects an email with no @" (${contract.id}) green: your report`), green.stdout);
    assert.doesNotMatch(green.stdout, /storytree contract show/, green.stdout);
    health = await contractHealth(library).health(contract.id);
    assert.deepEqual([health.reported.state, health.reported.by, health.reported.note, health.verified.state], ["passing", "claude-code claude-1", undefined, "not-checked"]);
    const shown = await world.run(["contract", "show", contract.id]);
    assert.match(shown.stdout, /reported: passing, by claude-code claude-1, /);
    const history = await contractHealth(library).healthHistory(contract.id);
    assert.equal(history.length, 2);

    for (const [args, code, said] of [
      [["contract", "report", capability.id, "--result", "green", "--project", world.project], 1, /rolled up from its contracts/],
      [["contract", "report", story.id, "--result", "green", "--project", world.project], 1, /rolled up from its contracts/],
      [["contract", "report", "contract_000000000000", "--result", "green", "--project", world.project], 1, /contract_000000000000/],
      [["contract", "report", contract.id, "--result", "amber", "--project", world.project], 2, /red or green[\s\S]*usage: storytree contract report <contract> --result red\|green/],
      [["contract", "report", contract.id, "--project", world.project], 2, /--result/],
    ] as const) {
      const refused = await world.run(args, session);
      assert.equal(refused.code, code, `${args.join(" ")}: ${refused.stdout}${refused.stderr}`);
      assert.match(refused.stderr, said);
    }
    assert.equal((await contractHealth(library).healthHistory(contract.id)).length, 2, "a refusal writes nothing");

    const help = await world.run(["contract", "--help"]);
    assert.match(help.stdout + help.stderr, /contract report <contract> --result red\|green/);
  });
});

test("10.14 each `storytree contract` command refuses a flag it does not read, exit 2, naming the flag and its usage, and lists or writes nothing; `contract list` names the positional <story|capability> as the way to narrow", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const capability = await library.addCapability({ title: "4 · Email form", story: story.id });
    const contract = await library.addContract({ title: "4.1 · Rejects an email with no @", capability: capability.id });

    const listed = await world.run(["contract", "list", "--capability", capability.id]);
    assert.equal(listed.code, 2, listed.stderr);
    assert.match(listed.stderr, /--capability/);
    assert.match(listed.stderr, /storytree contract list <story\|capability>/);
    assert.ok(!listed.stdout.includes(contract.id), listed.stdout);

    for (const [args, flag, usage] of [
      [["contract", "show", contract.id, "--verbose", "yes"], /--verbose/, /usage: storytree contract show <contract>/],
      [["contract", "report", contract.id, "--result", "green", "--reason", "ran it", "--project", world.project], /--reason/, /usage: storytree contract report <contract> --result red\|green/],
    ] as const) {
      const refused = await world.run(args);
      assert.equal(refused.code, 2, `${args.join(" ")}: ${refused.stdout}${refused.stderr}`);
      assert.match(refused.stderr, flag);
      assert.match(refused.stderr, usage);
      assert.equal(refused.stdout, "", refused.stdout);
    }
    assert.equal((await contractHealth(library).healthHistory(contract.id)).length, 0, "a refused report writes nothing");
  });
});

test("10.15 the plan view reads edges (ADR-1282 D1): `storytree tree` lists each story's edges with their contracts, `contract list` of a story lists its edges' contracts under their edge, and `contract show` of an edge's contract names its edge, from › to, or its id alone once the edge is retired", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "4 · Email form", story: story.id });
    const page = await library.addCapability({ title: "5 · Welcome page", story: story.id });
    const edge = await library.addEdge({ from: page.id, to: form.id });
    const contract = await library.addContract({ title: "Takes the address the form sent", edge: edge.id });
    await contractHealth(library).reportHealth(contract.id, "passing", { by: "agent" });

    const tree = await world.run(["tree"]);
    assert.equal(tree.code, 0, tree.stderr);
    const lines = tree.stdout.split(/\r?\n/);
    const at = lines.indexOf(`  edge: 5 · Welcome page › 4 · Email form  [${edge.id}]`);
    assert.ok(at > lines.findIndex((line) => line.includes(`[${page.id}]`)), tree.stdout);
    assert.match(lines[at + 1]!, new RegExp(`^      - 5\\.1 · Takes the address the form sent  \\[${contract.id}\\]  agent says passing`), tree.stdout);

    const listed = await world.run(["contract", "list", story.id]);
    assert.equal(listed.code, 0, listed.stderr);
    const rows = listed.stdout.split(/\r?\n/);
    const row = rows.indexOf(`edge: 5 · Welcome page › 4 · Email form  [${edge.id}]`);
    assert.ok(row >= 0, listed.stdout);
    assert.match(rows[row + 1]!, new RegExp(`^  - 5\\.1 · Takes the address the form sent  \\[${contract.id}\\]  agent says passing`), listed.stdout);
    assert.ok(!listed.stdout.includes("No contracts yet."), listed.stdout);

    const shown = await world.run(["contract", "show", contract.id]);
    assert.equal(shown.code, 0, shown.stderr);
    const said = shown.stdout.split(/\r?\n/);
    assert.equal(said[1], `edge: 5 · Welcome page › 4 · Email form  [${edge.id}]`, shown.stdout);
    assert.ok(!shown.stdout.includes("capability:"), shown.stdout);

    await library.retire(edge.id, "the page reads the address another way");
    const orphaned = await world.run(["contract", "show", contract.id]);
    assert.equal(orphaned.code, 0, orphaned.stderr);
    assert.equal(orphaned.stdout.split(/\r?\n/)[1], `edge: [${edge.id}]`, orphaned.stdout);
  });
});

test("10.16 `storytree plan --id <story|capability|arc>` prints that part of the plan as show_plan given the id answers it; `storytree plan <id>` is refused naming `storytree plan --id <id>`", async () => {
  await inWorld(command, async (world) => {
    const library = await world.library();
    const story = await library.addStory({ title: "Visitor can sign up" });
    const form = await library.addCapability({ title: "Email form", story: story.id });
    await library.addContract({ title: "1.1 · Rejects an email with no @", capability: form.id });
    await library.addStory({ title: "Visitor can log in" });
    const arc = await workRecords(library).createArc({ title: "Sign-up works", intent: "Visitors can sign up", endState: "The form sends its email" });

    const one = await world.run(["plan", "--id", story.id]);
    assert.equal(one.code, 0, one.stderr);
    assert.match(one.stdout, new RegExp(`^Story "Visitor can sign up" \\(${story.id}\\)`));
    assert.match(one.stdout, /Contract "1\.1 · Rejects an email with no @"/);
    assert.doesNotMatch(one.stdout, /Visitor can log in|Sign-up works/);

    const word = await world.run(["plan", arc.id]);
    assert.equal(word.code, 2, word.stdout);
    assert.match(word.stderr, new RegExp(`storytree plan --id ${arc.id}`));
  });
});
