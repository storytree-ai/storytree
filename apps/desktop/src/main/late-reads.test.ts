import assert from "node:assert/strict";
import { test } from "node:test";

import { readerName } from "@storytree/library/reads";
import { PAGE_READS_CHANNELS } from "@storytree/app/surfaces";
import { FOREST_CHANNELS } from "@storytree/forest/page";

import { createBridge } from "../bridge.js";
import { answerPage } from "../page-operations.js";
import { lateReads, projectAnswers, readerPerChannel } from "./late-reads.js";

function library(name: string) {
  return {
    listProjects: () => [`${name}'s project`],
    projectTree: async (project: unknown) => `${name}'s tree of ${String(project)}`,
  };
}

test("8.5 · a page read asked before the library opens is refused saying so; once it opens, or reopens, the library open then answers it", async () => {
  let open: ReturnType<typeof library> | undefined;
  const reads = lateReads(["listProjects", "projectTree"], () => {
    if (open === undefined) throw new Error("the library is not open");
    return open;
  });
  assert.throws(() => reads.listProjects(), /the library is not open/);
  open = library("first");
  assert.equal(await reads.projectTree("storytree"), "first's tree of storytree");
  open = library("reopened");
  assert.deepEqual(reads.listProjects(), ["reopened's project"]);
});

test("8.5 · before the library opens the page sees no projects and choosing one is refused; once it opens, the choice is the library's", () => {
  let reads: ReturnType<typeof library> | undefined;
  let projects: { read(): unknown; choose(name: unknown): unknown } | undefined;
  const answers = projectAnswers({ reads: () => reads, projects: () => projects });
  assert.deepEqual(answers.listProjects(), []);
  assert.deepEqual(answers.projectSelection(), { projects: [], current: undefined });
  assert.throws(() => answers.chooseProject("storytree"), /The library is not open/);

  reads = library("opened");
  projects = { read: () => ({ projects: ["storytree"], current: "storytree" }), choose: (name) => `chose ${String(name)}` };
  assert.deepEqual(answers.listProjects(), ["opened's project"]);
  assert.deepEqual(answers.projectSelection(), { projects: ["storytree"], current: "storytree" });
  assert.equal(answers.chooseProject("storytree"), "chose storytree");
});

test("8.11 · each library read a page operation makes is counted against the reader \"app\" and that operation's channel, however long its answer runs", async () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc = readerPerChannel({ handle: (channel, listener) => { handlers.set(channel, listener); } });
  const reader = async () => { await Promise.resolve(); return readerName(); };
  answerPage(ipc, PAGE_READS_CHANNELS, Object.fromEntries(Object.keys(PAGE_READS_CHANNELS).map((method) => [method, reader])) as Record<keyof typeof PAGE_READS_CHANNELS, typeof reader>);
  answerPage(ipc, FOREST_CHANNELS, { codeSurvey: reader, pins: reader });

  const page = createBridge(async (channel, ...args) => handlers.get(channel)!({}, ...args)) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  assert.deepEqual(await Promise.all([page.changesSince!("storytree", 0), page.contextReadings!("storytree", []), page.codeSurvey!("storytree")]), ["app changes-since", "app context-readings", "app code-survey"]);
  assert.ok(!readerName().startsWith("app "), "outside an answer, the process's reader reads");
});

test("1.7 · the app's own asks of the library are made of the open library and answer with its answer; with no library open, or once the app is quitting, they are never made and answer undefined", async () => {
  const { askOpenLibrary } = await import("./late-reads.js");
  const opened = library("opened");
  const asked: unknown[] = [];
  const ask = (given: ReturnType<typeof library>) => {
    asked.push(given);
    return given.listProjects();
  };

  assert.deepEqual(askOpenLibrary(opened, false, ask), ["opened's project"]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0], opened);

  asked.length = 0;
  assert.equal(askOpenLibrary(undefined, false, ask), undefined, "no library, not quitting");
  assert.equal(askOpenLibrary(opened, true, ask), undefined, "library open, quitting");
  assert.equal(askOpenLibrary(undefined, true, ask), undefined, "no library, quitting");
  assert.deepEqual(asked, []);
});
