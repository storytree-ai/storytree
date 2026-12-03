import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Homes } from "@storytree/session-management";
import { seedStarterPack } from "@storytree/app-setup/project";
import { writeMarker } from "@storytree/project-and-caller/testing/folders";
import { approveCheckout, dropTestProjects, placeTestServer, testServerUrl } from "@storytree/project-and-caller/testing/pg";
import { connect } from "@storytree/library";
import { codex } from "../testing/agent.js";

export async function ownFactory(name: string): Promise<void> {
  const storytree = await connect({ url: testServerUrl() });
  try {
    const library = await storytree.openProject(name);
    try {
      await library.markFactory();
      await seedStarterPack(library);
    } finally {
      await library.close();
    }
  } finally {
    await storytree.close();
  }
}

export const ANSWERED = {
  gh: async () => "signed in" as const,
  machine: async () => ({ claude: "signed in", codex: "signed in", git: "present", node: { state: "ok", version: "v24.1.0" }, waitMs: 5_000 }) as const,
};

export const CLAUDE_SETTINGS = {
  permissions: { allow: ["Bash(npm test:*)"] },
  model: "opus",
  hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo mine" }] }] },
};

export const CODEX_CONFIG = 'model = "gpt-5"\n\n[mcp_servers.storytree]\ncommand = "node"\nargs = ["storytree-mcp.mjs"]\n';

export interface Home {
  homes: Required<Pick<Homes, "claude" | "codex">>;
  claudeSettings: string;
  codexConfig: string;
  codexHooks: string;
  storytreeHome: string;
}

export function throwawayHome(dir: string): Home {
  const claude = path.join(dir, ".claude");
  const codexHome = path.join(dir, ".codex");
  const storytreeHome = path.join(dir, ".storytree", "0.3");
  for (const folder of [claude, codexHome, storytreeHome]) mkdirSync(folder, { recursive: true });
  writeFileSync(path.join(claude, "settings.json"), `${JSON.stringify(CLAUDE_SETTINGS, null, 2)}\n`);
  writeFileSync(path.join(codexHome, "config.toml"), CODEX_CONFIG);
  placeTestServer(path.join(storytreeHome, "pgdata"));
  return {
    homes: { claude, codex: codexHome },
    claudeSettings: path.join(claude, "settings.json"),
    codexConfig: path.join(codexHome, "config.toml"),
    codexHooks: path.join(codexHome, "hooks.json"),
    storytreeHome,
  };
}

export function readJson(file: string): Record<string, unknown> {
  return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
}

export type Storytree = Awaited<ReturnType<typeof connect>>;

export const READ_FIRST = { title: "Read first", description: "Read first.", statement: "Read before you act.", why: "Less to undo.", howToApply: "Open it." };

export function answered(text: string): string {
  return text.split("\n\nHow to work with storytree")[0]!;
}

export function role(title: string, said: string) {
  return { title, description: `The ${title}.`, oneLine: `Works as the ${title}.`, role: `${said} role.`, outcome: `${said} outcome.`, tools: "Everything.", workflow: `${said} workflow.`, escalation: `${said} escalation.` };
}

export async function productFolderIn(dir: string, home: Home, project: string): Promise<string> {
  const folder = path.join(dir, project);
  mkdirSync(folder);
  writeMarker(folder, `${JSON.stringify({ project })}\n`);
  await approveCheckout(folder, project, home.storytreeHome);
  return folder;
}

export async function seedFactoryProjects(storytree: Storytree, names: { factory: string; product: string; plain: string }): Promise<void> {
  const made = await storytree.openProject(names.factory);
  await made.markFactory();
  const reading = await made.writeKnowledge("principle", READ_FIRST);
  for (const [title, said] of [["session-orchestrator", "Factory's session"], ["change-reviewer", "Factory's review"], ["explorer", "Factory's search"]] as const) {
    await made.writeKnowledge("agent", { ...role(title, said), context: [reading.id] });
  }
  await made.close();
  const built = await storytree.openProject(names.product);
  await built.recordFactory(names.factory);
  await built.close();
  const own = await storytree.openProject(names.plain);
  const ownReading = await own.writeKnowledge("principle", READ_FIRST);
  await own.writeKnowledge("agent", { ...role("session-orchestrator", "Plain session"), context: [ownReading.id] });
  await own.close();
}

export async function seedEdgeFactories(storytree: Storytree, names: { roleless: string; roleless2: string; gone: string; notFactory: string; notFactoryProduct: string }): Promise<void> {
  const { roleless, roleless2, gone, notFactory, notFactoryProduct } = names;
  const bare = await storytree.openProject(roleless);
  await bare.markFactory();
  const bareReading = await bare.writeKnowledge("principle", READ_FIRST);
  await bare.writeKnowledge("agent", { ...role("explorer", "Bare search"), context: [bareReading.id] });
  await bare.close();
  await (await storytree.openProject(gone)).close();
  const plainOne = await storytree.openProject(notFactory);
  const plainReading = await plainOne.writeKnowledge("principle", READ_FIRST);
  await plainOne.writeKnowledge("agent", { ...role("session-orchestrator", "Not a factory's session"), context: [plainReading.id] });
  await plainOne.close();
  for (const [project, named] of [[roleless2, roleless], [notFactoryProduct, notFactory]] as const) {
    const one = await storytree.openProject(project);
    await one.recordFactory(named);
    await one.close();
  }
  const goneProduct = await storytree.openProject(`${gone}-p`);
  await goneProduct.recordFactory(gone);
  await goneProduct.close();
  await dropTestProjects([gone]);
}
