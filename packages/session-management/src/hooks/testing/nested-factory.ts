import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { connect } from "@storytree/library";
import { git, withTempDir } from "@storytree/project-and-caller/testing/folders";
import { dropTestProjects, testServerUrl, uniqueProjectName } from "@storytree/project-and-caller/testing/pg";
import { workRecords } from "@storytree/work-records";
import { openActivityLog } from "../../activity/index.js";
import { claim } from "../../claims/index.js";
import { projectFolder, storytreeHome } from "../../testing/hook-world.js";

export interface NestedFactory {
  readonly project: string;
  readonly factory: string;
  readonly home: string;
  readonly folder: string;
  readonly nested: string;
  readonly otherLane: string;
  readonly tools: string;
  readonly mine: string;
  readonly env: NodeJS.ProcessEnv;
}

export async function inNestedFactory(body: (world: NestedFactory) => Promise<void>): Promise<void> {
  await withTempDir(async (dir) => {
    const project = uniqueProjectName();
    const home = storytreeHome(dir, true);
    const folder = await projectFolder(dir, project);
    const packaged = path.join(folder, "packages", "talk-to-storytree-by-voice", "src");
    mkdirSync(packaged, { recursive: true });
    writeFileSync(path.join(packaged, "tools.ts"), "/**\n * Capability 2 · The read tools\n */\n");
    writeFileSync(path.join(folder, ".gitignore"), ".claude/worktrees/\n");
    git(folder, "init", "-q");
    git(folder, "add", ".");
    git(folder, "commit", "-q", "-m", "site");
    const factory = path.join(dir, "factory");
    const source = path.join(factory, "plugins", "voice", "src");
    mkdirSync(source, { recursive: true });
    writeFileSync(path.join(source, "listen.ts"), "/**\n * Capability 1 · Listening\n */\n");
    writeFileSync(path.join(source, "tools.ts"), "/**\n * Capability 2 · The read tools\n */\n");
    writeFileSync(path.join(source, "speak.ts"), "/**\n * Capability 3 · Speaking\n */\n");
    git(factory, "init", "-q");
    git(factory, "add", ".");
    git(factory, "commit", "-q", "-m", "plugin");
    const nested = path.join(folder, ".claude", "worktrees", "factory-increment-voice-a1b2c3");
    git(factory, "worktree", "add", "-q", "-b", "factory-lane", nested, "HEAD");
    const otherLane = path.join(folder, ".claude", "worktrees", "other-lane");
    git(folder, "worktree", "add", "-q", "-b", "other-lane", otherLane, "HEAD");
    const storytree = await connect({ url: testServerUrl() });
    const log = await openActivityLog(testServerUrl());
    try {
      const library = await storytree.openProject(project);
      const imported = await library.importPluginPlan("voice", {
        story: { title: "Talk to storytree by voice" },
        capabilities: ["1 · Listening", "2 · The read tools", "3 · Speaking"].map((title) => ({ title, proposed: false, contracts: [] })),
      });
      const voice = (await library.projectTree()).stories.find((story) => story.id === imported.story)!;
      const idOf = (title: string) => voice.capabilities.find((one) => one.title === title)!.id;
      const [listen, tools, speak] = [idOf("1 · Listening"), idOf("2 · The read tools"), idOf("3 · Speaking")];
      const arc = await workRecords(library).createArc({ title: "Voice", intent: "Talk by voice", endState: "Voice reads", stories: [voice.id] });
      const park = async (title: string, capability: string) => (await workRecords(library).addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities: [capability] })).id;
      const held = await park("listening", listen);
      const mine = await park("speaking", speak);
      assert.equal((await claim({ log, library, project, session: "holder", harness: "codex" }, held, "driving listening")).ok, true);
      assert.equal((await claim({ log, library, project, session: "shell", harness: "claude-code" }, mine, "driving speaking")).ok, true);

      await body({ project, factory, home, folder, nested, otherLane, tools, mine, env: { STORYTREE_TEST_GUARD_MS: "60000", STORYTREE_FACTORY: factory } });
    } finally {
      await log.close();
      await storytree.close();
      await dropTestProjects([project]);
    }
  });
}
