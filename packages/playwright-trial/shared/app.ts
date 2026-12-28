import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { openJourney } from "@storytree/app-setup/journey-events";
import { connect } from "@storytree/library";
import { findBinaries, start } from "@storytree/local-postgres";

export const APP_TITLE = "1.900 the app opens its window on the library's story, with no error from the page or the main process";
const desktop = path.join(import.meta.dirname, "../../../apps/desktop");
const APP_OWNER = "the storytree 0.3 desktop app";

async function seededHome(): Promise<string> {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-trial-"));
  const journey = openJourney({ home, appVersion: "0.3.0" });
  try { journey.choose(false); } finally { journey.close(); }
  const postgres = await start({ dataDir: path.join(home, "pgdata"), owner: APP_OWNER, bin: findBinaries({ resolveFrom: desktop }) });
  try {
    const storytree = await connect({ url: postgres.url });
    try {
      const project = await storytree.openProject("smoke");
      const story = await project.addStory({ title: "Smoke story" });
      await project.addCapability({ title: "Smoke capability", story: story.id });
    } finally { await storytree.close(); }
  } finally { await postgres.stop(); }
  return home;
}

export async function appCase(electron: any): Promise<void> {
  const home = await seededHome();
  const { ELECTRON_RUN_AS_NODE: _, NODE_OPTIONS: _options, ...env } = process.env;
  const errors: string[] = [];
  let app: any;
  try {
    app = await electron.launch({
      executablePath: createRequire(path.join(desktop, "package.json"))("electron"),
      args: [desktop, "--project", "smoke", "--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      env: { ...env, STORYTREE_HOME: home }, timeout: 30_000,
    });
    const window = await app.firstWindow({ timeout: 30_000 });
    window.on("pageerror", (error: Error) => errors.push(`page: ${error.message}`));
    await window.waitForFunction(() => document.body?.dataset.state === "ready", undefined, { timeout: 30_000 });
    await window.waitForFunction(() => document.body.innerText.includes("Smoke story"), undefined, { timeout: 15_000 });
    const visible = await app.evaluate(({ BrowserWindow }: any) => BrowserWindow.getAllWindows().map((each: any) => each.isVisible()));
    assert.deepEqual(visible, [true], "one window, shown");
    errors.push(...readFileSync(path.join(home, "app.log"), "utf8").split("\n").filter(line => /main process (uncaught|unhandled)/.test(line)));
    assert.deepEqual(errors, [], "no error from the page or the main process");
  } catch (error) {
    if (errors.length > 0) throw new Error(`${(error as Error).message}\nerrors seen: ${errors.join(" | ")}`, { cause: error });
    throw error;
  } finally {
    await app?.close().catch(() => {});
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
}
