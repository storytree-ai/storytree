import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { experimentalAppWindow } from "@storytree/browser-pictures";
import { expect, test } from "@storytree/browser-pictures/runner";
import { removeTemp, scaled } from "@storytree/test-waits";

// @ts-expect-error: a plain .mjs script, outside the typed source
import { throwawayApp } from "../throwaway-app.mjs";

const ENTRIES = ["./door/main.ts", "./door/preload.ts", "./door/page.ts"];
const desktop = fileURLToPath(new URL("..", import.meta.url));
const STORY = "The only story in this library";

interface Library {
  openProject(name: string): Promise<{ addStory(story: { title: string }): Promise<unknown> }>;
}

function build(): void {
  for (const entry of ENTRIES) assert.ok(existsSync(new URL(entry, import.meta.url)), `the app has no entry file ${entry}`);
  const { NODE_OPTIONS: _options, ...env } = process.env;
  const built = spawnSync(process.execPath, ["--import", "tsx", "build.mjs"], { cwd: desktop, env, encoding: "utf8" });
  assert.equal(built.status, 0, `the app did not build:\n${built.stdout}${built.stderr}`);
}

test("1.57 · the built app, started on a library holding one story, shows one window with that story's title on it, and neither its page nor its main process reports an error", async () => {
  test.setTimeout(scaled(150_000));
  build();
  const kept = process.env.STORYTREE_HOME;
  const throwaway = await throwawayApp("storytree-app-window-");
  try {
    await throwaway.seeded(async (storytree: Library) => {
      const project = await storytree.openProject("smoke");
      await project.addStory({ title: STORY });
    });
    const { ELECTRON_RUN_AS_NODE: _node, NODE_OPTIONS: _options, ...env } = process.env;
    const errors: string[] = [];
    const mainErrors = () => {
      const log = path.join(throwaway.home, "app.log");
      return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(line => /main process (uncaught|unhandled)/.test(line)) : [];
    };
    await experimentalAppWindow({
      executablePath: createRequire(path.join(desktop, "package.json"))("electron") as string,
      args: [desktop, "--project", "smoke", "--no-sandbox", "--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
      env: { ...env, STORYTREE_HOME: throwaway.home } as Record<string, string>,
      timeoutMs: scaled(30_000),
    }, async ({ app, window }) => {
      window.on("pageerror", error => errors.push(error.message));
      const pageErrors = async () => [...new Set([...(await window.pageErrors()).map(error => error.message), ...errors])];
      try {
        await expect(window.locator("body"), "the page reaches its ready state").toHaveAttribute("data-state", "ready", { timeout: scaled(30_000) });
        await expect(window.locator("body"), "the story's title is on the window").toContainText(STORY, { timeout: scaled(15_000), useInnerText: true });
        await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(each => each.isVisible())), { message: "one window, shown" }).toEqual([true]);
      } catch (error) {
        throw new Error(`${(error as Error).message}\npage errors: ${JSON.stringify(await pageErrors())}\nmain process errors: ${JSON.stringify(mainErrors())}`, { cause: error });
      }
      assert.deepEqual(await pageErrors(), [], "the page reports no error");
      assert.deepEqual(mainErrors(), [], "the main process reports no error");
    });
  } finally {
    if (kept === undefined) delete process.env.STORYTREE_HOME;
    else process.env.STORYTREE_HOME = kept;
    await removeTemp(throwaway.home);
  }
});
