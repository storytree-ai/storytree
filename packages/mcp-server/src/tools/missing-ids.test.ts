import assert from "node:assert/strict";
import { test } from "node:test";
import { connect, type Library } from "@storytree/library";
import { claudeCode, withAgent, type Agent } from "../testing/agent.js";
import { registerPlanTools } from "./plan-tools.js";
import { registerWorkTools } from "./work-tools.js";
import type { Answer, Call, Define } from "./server.js";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { withProject, type World } from "../testing/tool-world.js";

async function withBuiltProject(body: (world: World & { other: string; built: Library }) => Promise<void>): Promise<void> {
  await withProject(async (world) => {
    const other = uniqueProjectName();
    const storytree = await connect({ url: testServerUrl() });
    try {
      await world.library.markFactory();
      const built = await storytree.openProject(other);
      await built.recordFactory(world.project);
      await body({ ...world, other, built });
    } finally {
      try {
        await storytree.close();
      } finally {
        await dropTestProjects([other]);
      }
    }
  });
}

type Asked = readonly (readonly [string, Record<string, unknown>, string])[];
type Ask = (tool: string, input: Record<string, unknown>) => Promise<{ refused: boolean; text: string }>;

function writingNothing(library: Library): Library {
  return new Proxy(library, {
    get(target, key) {
      if (key === "editCapability" || key === "editEdge") return async () => null;
      const value = Reflect.get(target, key) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

async function answered(groups: readonly (readonly [Ask, Asked])[]): Promise<void> {
  const said: unknown[] = [];
  const expected: unknown[] = [];
  for (const [ask, cases] of groups) {
    for (const [tool, input, meant] of cases) {
      const { refused, text } = await ask(tool, input);
      said.push([tool, refused, text]);
      expected.push([tool, true, meant]);
    }
  }
  assert.deepEqual(said, expected);
}

const through = (agent: Agent, project: string): Ask => async (tool, input) => {
  const { isError, text } = await agent.callExactly(tool, { project, ...input });
  return { refused: isError, text };
};

function handled({ folder, project, library, log }: World): Ask {
  const acts = new Map<string, (args: never, call: Call) => Promise<Answer>>();
  const define = ((name, _description, _input, act) => acts.set(name, act as never)) as Define;
  registerWorkTools(define);
  registerPlanTools(define);
  const call = { library, log, project, folder, caller: { session: "claude-1" }, writer: { actor: "session:claude-1" }, quietMs: 60_000, agent: "orchestrator" } as Call;
  return async (tool, input) => {
    const { refused, text } = await acts.get(tool)!(input as never, call);
    return { refused: refused === true, text };
  };
}

test("10.86 · A work tool given an arc, increment or question id its library does not hold is refused naming the project searched", async () => {
  await withBuiltProject(async (world) => {
    const { folder, project, library, other } = world;
    const arc = (await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" })).id;
    const open = (await workRecords(library).addIncrement({ arc, title: "Email form", objective: "Build it", body: "Steps." })).id;
    const [noArc, noIncrement, noQuestion] = ["arc_000000000000", "increment_000000000000", "question_000000000000"];
    const increment = `There is no increment ${noIncrement} in project "${project}".`;
    const waiter = `There is no increment or arc ${noIncrement} in project "${project}".`;
    const question = `There is no question ${noQuestion} in project "${project}".`;
    const ask = { arc, title: "Which mailer?", stakes: "Sign-up waits", statement: "Mailgun or SES?", context: "Both free", options: "1. Mailgun 2. SES" };

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      await answered([
        [handled(world), [
          ["park_arc", { arc: noArc, parked: true }, `There is no arc ${noArc} in project "${project}".`],
          ["park_arc", { arc: noArc, parked: false }, `There is no arc ${noArc} in project "${project}".`],
          ["close_increment", { increment: noIncrement, disposition: "withdrawn", note: "Overtaken" }, increment],
          ["move_increment", { increment: noIncrement, to: arc, reason: "Belongs there" }, increment],
          ["add_remedies", { increment: noIncrement, frictions: ["friction_000000000000"] }, increment],
        ]],
        [through(agent, project), [
          ["set_wait", { waiter: noIncrement, for: "owner", note: "Sign in", why: "Mail cannot send" }, increment],
          ["set_wait", { waiter: noIncrement, on: open, reason: "First" }, waiter],
          ["clear_wait", { waiter: noIncrement, on: open, reason: "No longer" }, waiter],
          ["clear_wait", { waiter: noIncrement, for: "owner", reason: "Done" }, waiter],
          ["correct_question", { question: noQuestion, title: "Which post?" }, question],
          ["settle_question", { question: noQuestion, answer: "Mailgun" }, question],
          ["move_question", { question: noQuestion, to: arc, reason: "Belongs there" }, question],
          ["retire_question", { question: noQuestion, reason: "Wrong" }, question],
          ["raise_question", { ...ask, holds: [noIncrement] }, `There is no increment ${noIncrement} in project "${project}" to hold on the question. Nothing was written.`],
          ["settle_question", { question: noQuestion, answer: "Mailgun", project: other }, `There is no question ${noQuestion} in project "${other}".`],
        ]],
      ]);
    });
    assert.deepEqual(await workRecords(library).listQuestions(), [], "no question was raised");
  });
});

test("9.65 · A plan tool given an id its library does not hold is refused naming the project searched", async () => {
  await withBuiltProject(async (world) => {
    const { folder, project, library, other } = world;
    const arc = (await workRecords(library).createArc({ title: "Launch", intent: "Ship it", endState: "It is live" })).id;
    const story = await library.addStory({ title: "Sign up" });
    const capability = (await library.addCapability({ story: story.id, title: "Email form" })).id;
    const closed = (await workRecords(library).addIncrement({ arc, title: "Sign-up page", objective: "Build it", body: "Steps." })).id;
    await workRecords(library).closeIncrement(closed, { pr: "#1", disposition: "landed" });
    const password = (await library.addCapability({ story: story.id, title: "Password" })).id;
    const edge = (await library.addEdge({ from: password, to: capability })).id;
    const [noCapability, noIncrement] = ["capability_000000000000", "increment_000000000000"];
    const goneAsWritten = handled({ ...world, library: writingNothing(library) });
    const notFound = `Nothing in project "${project}" has the id ${noCapability}`;
    const notShown = ": give show_plan a story's, a capability's or an arc's id, or none for the whole plan.";
    const notOpen = (id: string, where = "") => `${id} is not an open increment${where}, so no contract was planned: give the open increment that makes it true, or none.`;

    await withAgent(folder, claudeCode("claude-1"), async (agent) => {
      await answered([
        [handled(world), [
          ["plan_contract", { capability, title: "Rejects a blank address", increment: noIncrement }, notOpen(noIncrement, ` in project "${project}"`)],
          ["plan_contract", { capability, title: "Rejects a blank address", increment: closed }, notOpen(closed)],
          ["plan_contract", { capability, title: "Rejects a blank address", increment: arc }, notOpen(arc)],
        ]],
        [goneAsWritten, [
          ["edit_plan", { id: capability, title: "Address form" }, `Nothing in project "${project}" has the id ${capability} any more.`],
          ["plan_edge", { from: password, to: capability, description: "The address" }, `Nothing in project "${project}" has the id ${edge} any more.`],
        ]],
        [through(agent, project), [
          ["edit_plan", { id: noCapability, title: "Address form" }, `${notFound}; show_plan lists every id.`],
          ["show_plan", { id: noCapability }, `${notFound}${notShown}`],
          ["show_plan", { id: noCapability, project: other }, `Nothing in project "${other}" has the id ${noCapability}${notShown}`],
          ["retire_from_plan", { id: noCapability, reason: "Overtaken" }, `${noCapability} is not a capability, contract or edge in project "${project}": only those are retired here.`],
          ["mark_built", { capability: noCapability, built: true }, `${noCapability} is not a capability in project "${project}".`],
          ["mark_built", { capability: noCapability, built: true, project: other }, `${noCapability} is not a capability in project "${other}".`],
        ]],
      ]);
    });
    assert.deepEqual(await library.list("contract"), [], "no contract was planned");
  });
});
