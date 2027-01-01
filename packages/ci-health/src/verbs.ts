import { verb, VerbRefusal, type VerbFamily } from "@storytree/library/verbs";
import { workRecords } from "@storytree/work-records";

const worklist = verb({
  baseSet: "process_529c2dd67bbf · Pre-merge librarian pass",
  command: { family: "health", name: "worklist", summary: "the oldest three capabilities that are not healthy, with why, who moves each and since when" },
  tool: { absent: "the MCP server's own health_worklist tool gives the worklist" },
  inputs: {},
  async act(_input, { library, folder }) {
    const [{ heldBack }, { healthWorklistAt }, { readStandIns }, { pluginFolder }] = await Promise.all([import("@storytree/contract-health/reports"), import("@storytree/map/read"), import("@storytree/project-and-caller"), import("@storytree/plugin-loader/factory")]);
    const standIns = readStandIns();
    const all = await healthWorklistAt(library, folder, (plugin) => pluginFolder(standIns, plugin));
    const held = heldBack(all);
    const listed = all.filter(({ waits }) => waits === undefined);
    if (listed.length === 0) return { text: ["Nothing waits on the health worklist: every capability is healthy or already routed.", ...(held === undefined ? [] : [held])].join("\n") };
    const shown = listed.slice(0, 3);
    const lines = shown.map(({ capability, title, status, why, since, failure }) =>
      `${title}  [${capability}]  ${status} — ${why.reason}, the ${why.mover}'s to move${why.contracts.length === 0 ? "" : `: ${why.contracts.join(", ")}`}; since ${since.slice(0, 10)}` +
      (failure === undefined ? "" : `; its verified note: ${failure}`),
    );
    if (listed.length > shown.length) lines.push(`${listed.length - shown.length} more wait.`);
    if (held !== undefined) lines.push(held);
    return { text: lines.join("\n"), next: [{ command: `library read ${shown[0]!.capability}`, why: "read it whole before routing it" }] };
  },
});

const ci = verb({
  command: { family: "health", name: "ci", summary: "read this project's CI test results (its newest push run on GitHub) into its verified health" },
  tool: { absent: "reading a project's CI is a step for its terminal" },
  inputs: {},
  async act(_input, { library, folder }) {
    const { ghApi, gitIn, readProjectCi } = await import("./read-ci/read-ci.js");
    const read = await readProjectCi({ library, git: gitIn(folder), github: ghApi() });
    if (!read.written) return { text: read.why };
    return {
      text: `Read ${read.tests} test results from ${read.run} (commit ${read.commit.slice(0, 12)}): ${read.passing} contracts verified passing, ${read.failing} failing, ${read.notChecked} not checked by a skip` +
        `${read.unmatched === 0 ? "." : `; ${read.unmatched} results named no contract of one story.`}` +
        read.uncredited.map(({ test, number, reason, story }) => `\n  ${test}: ${reason}${story === undefined ? "" : `; contract ${number} is ${story}'s`}`).join(""),
      next: [{ command: "tree", why: "see each contract's verified health beside the agent's report" }],
    };
  },
});

const contracts = verb({
  command: { family: "health", name: "contracts", summary: "name every contract linked to an increment that no test at a commit would credit" },
  tool: { absent: "a final hand-over's preflight in the project's checkout" },
  inputs: {
    increment: { kind: "text", word: 0, describe: "the increment whose linked contracts need a creditable test" },
    commit: { kind: "text", describe: "the pull request's head commit" },
  },
  async act({ increment, commit }, { library, folder }) {
    const { gitIn, uncreditedContractsAt } = await import("./read-ci/read-ci.js");
    const missing = await uncreditedContractsAt({ library, git: gitIn(folder), increment, commit });
    if (missing.length > 0) throw new VerbRefusal(`No test at ${commit} credits ${missing.join("; ")}`);
    return { text: `Every linked contract has a creditable test at ${commit}.` };
  },
});

const times = verb({
  baseSet: "process_c119421eb305 · CI times",
  command: { family: "health", name: "times", summary: "record this project's CI times from its GitHub Actions (runs, merges and the merge queue's per-package test times) and print the map's CI averages" },
  tool: { absent: "recording CI times is a step for its terminal, or the Mint box's schedule; the map shows the reading" },
  inputs: {},
  async act(_input, { project, folder, server }) {
    const [{ ghActions, recordCiTimes }, { ciTimesReading }, { ciTimesText }, { ciTimesPool }, { gitIn, repositoryOf }, { ciScopeRule }] = await Promise.all([
      import("./ci-times/record.js"), import("./ci-times/reading.js"), import("./ci-times/lines.js"), import("./ci-times/store.js"), import("./read-ci/read-ci.js"),
      import("./ci-times/scope.js"),
    ]);
    const repository = repositoryOf(await gitIn(folder)(["remote", "get-url", "origin"]).catch(() => ""));
    if (repository === undefined) return { text: "This project has no GitHub origin, so storytree has no CI runs to time; nothing was recorded." };
    if (server === undefined) throw new VerbRefusal("CI times are kept beside the library, and this door has no library server open.");
    const db = await ciTimesPool(server);
    const recorded = await recordCiTimes({ db, project, repository, actions: ghActions(), scopeOf: ciScopeRule(folder) });
    const reading = await ciTimesReading(db, project);
    return { text: [`Recorded ${recorded.runs} runs, ${recorded.pulls} merged pull requests and ${recorded.units} per-package test times from ${repository}.`, ...(reading === undefined ? [] : [ciTimesText(reading)])].join("\n") };
  },
});

const plugin = verb({
  command: { family: "health", name: "plugin", summary: "run a plugin, the checkout's own copy or this computer's factory's, by its own test command and record its tests as its story's verified health" },
  tool: { absent: "it runs the plugin's own test command, so it goes through the agent's shell, where its permission prompt applies (ADR-0630)" },
  inputs: { plugin: { kind: "text", word: 0, describe: "the plugin's name: its folder in the factory's plugins folder" } },
  async act({ plugin: name }, { library }) {
    const [{ readStandIns }, { pluginFolder }, { recordPluginTests }] = await Promise.all([import("@storytree/project-and-caller"), import("@storytree/plugin-loader/factory"), import("./plugin-run/plugin-run.js")]);
    const standIns = readStandIns();
    const read = await recordPluginTests({ library, factory: pluginFolder(standIns, name) ?? standIns.folder, plugin: name });
    if (!read.written) return { text: read.why };
    return {
      text: `Ran ${name}'s ${read.tests} tests${read.commit === undefined ? "" : ` (factory commit ${read.commit.slice(0, 12)})`}: ${read.passing} contracts verified passing, ${read.failing} failing, ${read.notChecked} not checked` +
        `${read.unmatched === 0 ? "." : `; ${read.unmatched} results named no contract of its story.`}`,
      next: [{ command: "tree", why: "see each contract's verified health beside the agent's report" }],
    };
  },
});

const local = verb({
  command: { family: "health", name: "local", summary: "run this project's own tests by its test command and record them as its verified health, as a local test run" },
  tool: { absent: "it runs the project's own test command, so it goes through the agent's shell, where its permission prompt applies (ADR-0630, ADR-1193 D2)" },
  inputs: {},
  async act(_input, { library, folder }) {
    const { localReadingText, recordLocalTests } = await import("./local-run/local-run.js");
    const read = await recordLocalTests({ library, folder });
    if (!read.written && read.unread) throw new VerbRefusal(read.why);
    if (!read.written) return { text: read.why };
    return {
      text: localReadingText(read),
      next: [{ command: "tree", why: "see each contract's verified health beside the agent's report" }],
    };
  },
});

const tell = verb({
  command: { family: "health", name: "tell", summary: "tell the owner by FYI each verified verdict turn of the last hours that its writer's role could not tell (CI's writes only health), release the work a red was waiting for, and queue or add to one investigation of each flaky test a red names" },
  tool: { absent: "a step for the Mint box's schedule, under the library owner's account (factory-health.sh)" },
  inputs: { hours: { kind: "count", optional: true, describe: "how many hours back to look for verdicts told to no one; 12 when not given" } },
  async act({ hours = 12 }, { library }) {
    const turns = await workRecords(library).tellUntold(new Date(Date.now() - hours * 3_600_000).toISOString());
    if (turns.length === 0) return { text: `Nothing untold: every verified verdict turn of the last ${hours} hours was already told.` };
    return {
      text: [`Told ${turns.length} verdict ${turns.length === 1 ? "turn" : "turns"} its writer could not:`, ...turns.map(({ title, at, released, investigated = [] }) => `  ${title} (verdict at ${at})${released.length === 0 ? "" : `; released ${released.join(", ")}`}${investigated.length === 0 ? "" : `; its flaky tests investigated by ${investigated.join(", ")}`}`)].join("\n"),
    };
  },
});

const investigate = verb({
  baseSet: "process_fa3bd3b16561 · Failed CI harvest",
  command: { family: "health", name: "investigate", summary: "queue, or add a flake to, the one investigation of a flaky test found outside own health (a pull request's or the merge queue's run), never friction (ADR-1352)" },
  tool: { absent: "a step for the Mint box's watcher, which retried the test's red as random" },
  inputs: {
    test: { kind: "text", describe: "the flaky test's title, as its run named it" },
    unit: { kind: "text", optional: true, describe: "the unit its run named it in (packages/<folder> or factory/plugins/<name>), which says its story" },
    seen: { kind: "text", describe: "what names this flake (a pull request at a head): evidence already holding it is not added again" },
    evidence: { kind: "text", describe: "the evidence line added for it" },
    found: { kind: "text", describe: "how it was found, as a clause" },
    by: { kind: "text", optional: true, describe: "who queues it, as the investigation's body says; storytree health investigate when not given" },
  },
  writes: true,
  async act({ test, unit, seen, evidence, found, by = "storytree health investigate" }, { library, writer }) {
    const { investigateFlakyTest } = await import("./investigate/investigate.js");
    const id = await investigateFlakyTest(library, { test, seen, evidence, found, by, ...(unit === undefined ? {} : { unit }) }, writer);
    return { text: id === undefined ? `"${test}" is not to be investigated: its arc was retired.` : `"${test}" is investigated by ${id}.` };
  },
});

export const HEALTH_FAMILIES: readonly VerbFamily[] = [
  { name: "health", summary: "the health worklist, and reading a project's CI, a local run of its own tests, or a factory plugin's own tests, into its verified health; recording its CI times", order: 18, verbs: [worklist, ci, contracts, times, local, plugin, tell, investigate] },
];
