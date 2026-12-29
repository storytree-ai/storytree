import { connect, type Library } from "@storytree/library";
import { waitUntil } from "@storytree/test-waits";
import { openActivityLog, type ActivityLog } from "../activity/index.js";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { type ClaimContext } from "../claims/index.js";

export interface World {
  log: ActivityLog;
  library: Library;
  project: string;
  emailForm: string;
  passwordReset: string;
  as(session: "A" | "B" | "C" | "D" | "E", options?: { quietMs?: number; log?: ActivityLog; branch?: string }): ClaimContext;
}

export async function withWorld(body: (world: World) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  const storytree = await connect({ url: testServerUrl() });
  const log = await openActivityLog(testServerUrl());
  try {
    const library = await storytree.openProject(project);
    const story = await library.addStory({ title: "Visitor can sign up" });
    const emailForm = (await library.addCapability({ title: "Email form", story: story.id })).id;
    const passwordReset = (await library.addCapability({ title: "Password reset", story: story.id })).id;
    const harnessOf = { A: "claude-code", B: "codex", C: "claude-code", D: "codex", E: "claude-code" } as const;
    await body({
      log,
      library,
      project,
      emailForm,
      passwordReset,
      as: (session, options = {}) => ({
        log: options.log ?? log,
        library,
        project,
        session,
        harness: harnessOf[session],
        ...(options.quietMs === undefined ? {} : { quietMs: options.quietMs }),
        ...(options.branch === undefined ? {} : { branch: options.branch }),
      }),
    });
  } finally {
    try {
      await log.close();
      await storytree.close();
    } finally {
      await dropTestProjects([project]);
    }
  }
}

export async function arcOf(library: Library, title = "Launch sign-up") {
  const [story] = (await library.projectTree()).stories;
  const arc = await workRecords(library).createArc({ title, intent: "Ship sign-up", endState: "Visitors sign up", stories: [story!.id] });
  return {
    arc: arc.id,
    park: async (name: string, capabilities: string[] = []) =>
      (await workRecords(library).addIncrement({ arc: arc.id, title: name, objective: `Build ${name}`, body: `${name}, red then green`, capabilities })).id,
  };
}

export async function statusOf(library: Library, arc: string, id: string): Promise<string | undefined> {
  return (await workRecords(library).arcView(arc))?.increments.find((increment) => increment.id === id)?.fields.status;
}

export async function clockPastLastLine(log: ActivityLog, project: string, ms: number, what: string): Promise<void> {
  const last = Date.parse((await log.since(project, 0)).lines.at(-1)!.at);
  await waitUntil(() => Date.now() > last + ms, ms + 1_000, what);
}
