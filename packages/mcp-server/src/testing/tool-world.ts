import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { connect, useStoryKinds, type Library } from "@storytree/library";

import { openActivityLog, type ActivityLog } from "@storytree/session-management";
import { frictionParts } from "@storytree/friction/closing";
import { idOf, type Agent } from "./agent.js";
import { withTempDir, writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";

export const TOOLS = [
  "add_remedies",
  "apply_pending",
  "attach_media",
  "attach_workspace",
  "check_plugin",
  "check_setup",
  "claim",
  "clear_own_runs",
  "clear_wait",
  "close_increment",
  "close_out",
  "correct_note",
  "correct_question",
  "edit_plan",
  "fence_plugin",
  "fetch_media",
  "file_owners",
  "find_text",
  "focus",
  "friction_drain",
  "health_worklist",
  "heartbeat",
  "hook_event",
  "import_plugin_plan",
  "import_project",
  "land",
  "lane_messages",
  "list_all_runs",
  "list_media",
  "list_own_runs",
  "make_workspace",
  "mark_built",
  "message_lane",
  "move_increment",
  "move_onto_factory",
  "move_question",
  "name_session",
  "new_plugin",
  "open",
  "park_arc",
  "park_increment",
  "pin",
  "pins",
  "plan_arc",
  "plan_capability",
  "plan_contract",
  "plan_edge",
  "plan_story",
  "plugin_contract",
  "prep_questions",
  "present_question",
  "queue_increment",
  "raise_question",
  "read_context",
  "read_measure",
  "record_friction",
  "record_resteer",
  "reinforce",
  "release",
  "remove_plugin_records",
  "report",
  "retire_from_plan",
  "retire_pin",
  "retire_question",
  "route",
  "schedule_due",
  "schedule_ran",
  "search_notes",
  "set_pool_policy",
  "set_up_project",
  "set_wait",
  "settle_question",
  "show_plan",
  "show_pool_policy",
  "stale_claims",
  "stop_own_run",
  "switch_factory",
  "take_starter_pack",
  "wire_pipeline",
  "write_note",
];

export const FOUNDED = { founding: { title: "Email first", text: "Signing up by email is the smallest thing that works" } };

export interface World {
  folder: string;
  project: string;
  library: Library;
  log: ActivityLog;
}

export async function withProject(body: (world: World) => Promise<void>): Promise<void> {
  const project = uniqueProjectName();
  const undo = useStoryKinds(frictionParts);
  await withTempDir(async (dir) => {
    const folder = path.join(dir, "site");
    mkdirSync(folder);
    writeMarker(folder, `${JSON.stringify({ project })}\n`);
    await approveCheckout(folder, project);
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      await body({ folder, project, library: await storytree.openProject(project), log });
    } finally {
      try {
        await log.close();
        await storytree.close();
      } finally {
        await dropTestProjects([project]);
        undo();
      }
    }
  });
}

export async function planned(agent: Agent) {
  const story = idOf(await agent.call("plan_story", { title: "Visitor can sign up", ...FOUNDED }));
  const arc = idOf(await agent.call("plan_arc", { title: "Launch v1", intent: "Ship sign-up", end_state: "Visitors can sign up", stories: [story] }));
  const capability = idOf(await agent.call("plan_capability", { story, title: "Email form", ...FOUNDED }));
  return { story, arc, capability };
}
