import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { build, type BuildOptions } from "esbuild";
import { removeTemp } from "@storytree/test-waits";

import { buildCommit, mainBuild, preloadBuild } from "./bundles.js";

const dist = path.join(tmpdir(), "storytree-bundles");

async function bundled(options: BuildOptions): Promise<{ text: string; outside: Set<string> }> {
  const result = await build({ ...options, write: false, metafile: true, logLevel: "silent" });
  const output = result.outputFiles.find((file) => file.path.endsWith(".cjs"))!;
  const outside = new Set(Object.values(result.metafile.outputs).flatMap((out) => out.imports.filter((one) => one.external).map((one) => one.path)));
  return { text: output.text, outside };
}

function run(text: string, electron: object, mainProcess: NodeJS.Process = process): Record<string, unknown> {
  const real = createRequire(import.meta.url);
  const module = { exports: {} as Record<string, unknown> };
  new Function("require", "module", "exports", "__filename", "__dirname", "process", text)((id: string) => id === "electron" ? electron : real(id), module, module.exports, path.join(dist, "bundle.cjs"), dist, mainProcess);
  return module.exports;
}

const isNodes = (name: string) => name.startsWith("node:") || builtinModules.includes(name);

const SANDBOX_LOADABLE = ["electron", "electron/common", "electron/renderer", "events", "node:events", "timers", "node:timers", "url", "node:url"];

test("4.37 · the main process bundles whole into main.cjs: it loads nothing from outside it but Node's own modules, Electron and the optional modules it never loads or loads lazily, so a packaged app needs no node_modules", { timeout: 120_000 }, async () => {
  const { outside } = await bundled({ ...mainBuild(dist), entryPoints: [fileURLToPath(new URL("../door/main.ts", import.meta.url))] });
  const optional = [
    "electron", "pg-native", "pg-cloudflare", "cloudflare:sockets", "@huggingface/transformers",
    "bufferutil", "utf-8-validate", "kerberos",
  ];
  assert.deepEqual([...outside].filter((name) => !isNodes(name) && !optional.includes(name)), []);
  assert.ok(outside.has("electron"));
});

test("8.10 · the preload script, bundled as the app bundles it, gives the page the bridge as `storytree` and nothing else, asking the main process only for stand-ins, with no sign-in for feedback even when a main process answers yes to the old question", { timeout: 60_000 }, async () => {
  const { text, outside } = await bundled({ ...preloadBuild(dist), entryPoints: [fileURLToPath(new URL("../door/preload.ts", import.meta.url))] });
  assert.deepEqual([...outside].filter((name) => !SANDBOX_LOADABLE.includes(name)), [], "the page's preload runs sandboxed, where any other module is not found and the bridge is never set");
  assert.ok(outside.has("electron"));
  const opened = (answers: Record<string, unknown>) => {
    const exposed: Record<string, Record<string, unknown>> = {};
    const asked: string[] = [];
    const invoked: unknown[][] = [];
    run(text, {
      contextBridge: { exposeInMainWorld: (name: string, api: Record<string, unknown>) => { exposed[name] = api; } },
      ipcRenderer: {
        sendSync: (channel: string) => { asked.push(channel); return answers[channel]; },
        invoke: async (...args: unknown[]) => { invoked.push(args); },
      },
    });
    return { exposed, asked, invoked };
  };
  const yesToSignIn = { "storytree:feedback-identity-offered": true };
  const views = [{ part: "keys", title: "Keys", url: "storytree-plugin://keys/index.html" }];
  const offered = opened({ ...yesToSignIn, "storytree:page-stand-ins": { channels: [{ askKeys: "keys:ask" }], views } });
  assert.deepEqual(offered.asked, ["storytree:page-stand-ins"]);
  assert.deepEqual(Object.keys(offered.exposed), ["storytree"]);
  const bridge = offered.exposed.storytree!;
  assert.equal("feedbackIdentity" in bridge, false);
  assert.deepEqual(bridge.pluginViews, views);
  await (bridge.askKeys as (...args: unknown[]) => Promise<unknown>)("one");
  assert.deepEqual(offered.invoked, [["keys:ask", "one"]], "a stand-in's channel is the main process's to answer");

  const withoutStandIns = opened(yesToSignIn);
  assert.equal("feedbackIdentity" in withoutStandIns.exposed.storytree!, false);
  assert.deepEqual(withoutStandIns.exposed.storytree!.pluginViews, []);
});

test("4.39 · a packaged build names the commit its checkout had when it was bundled, in its label from the first moment, so each main-process error it records points at that commit", { timeout: 60_000 }, async (t) => {
  const checkout = mkdtempSync(path.join(tmpdir(), "storytree-build-commit-"));
  t.after(() => removeTemp(checkout));
  const env = { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
  const git = (...args: string[]) => execFileSync("git", ["-C", checkout, "-c", "commit.gpgsign=false", ...args], { encoding: "utf8", env }).trim();
  git("init", "--quiet");
  git("commit", "--quiet", "--allow-empty", "-m", "a commit");
  const head = git("rev-parse", "HEAD");
  assert.equal(buildCommit(checkout), head);
  assert.equal(buildCommit(path.join(checkout, "..", "no-such-checkout")), undefined, "a build from no checkout names no commit");

  const label = async (commit: string | null) => {
    const { text } = await bundled({ ...mainBuild(dist, undefined, commit), entryPoints: [fileURLToPath(new URL("./packaged-build.ts", import.meta.url))] });
    return (run(text, {}) as { packagedBuild: (version: string) => string }).packagedBuild("0.3.2001");
  };
  assert.equal(await label(head), `version 0.3.2001 (commit ${head.slice(0, 7)})`);
  assert.equal(await label(null), "version 0.3.2001");
  const app = execFileSync("git", ["rev-parse", "HEAD"], { cwd: import.meta.dirname, encoding: "utf8" }).trim();
  assert.equal(mainBuild(dist).define.STORYTREE_BUILD_COMMIT, JSON.stringify(app), "the app's own build is stamped with its checkout's commit");
});

test("4.10 · in a copy that does not install releases, the main process makes no updater, so an update request can neither fetch a build nor restart the app", { timeout: 120_000 }, async (t) => {
  const home = mkdtempSync(path.join(tmpdir(), "storytree-releases-"));
  t.after(() => removeTemp(home));
  const { text } = await bundled({ ...mainBuild(dist), entryPoints: [fileURLToPath(new URL("./releases.ts", import.meta.url))] });
  const quitting: unknown[] = [];
  const app = { isPackaged: false, getAppPath: () => home, commandLine: { hasSwitch: () => false }, once: (...args: unknown[]) => { quitting.push(args); } };
  const releases = run(text, { app }) as {
    followReleases: (options: object, home: string, choice: () => unknown) => unknown;
    installedApp: () => boolean;
    releasesInstall: () => boolean;
  };
  assert.equal(releases.installedApp(), false);
  assert.equal(releases.releasesInstall(), false);
  assert.equal(releases.followReleases({}, home, () => "ask"), undefined);
  assert.deepEqual(quitting, [], "nothing checks for releases until the app quits");
});

test("library 3.5 · packaged desktop registration names the running version and current pending release in newer-schema refusals, while an unpackaged run keeps checkout advice", { timeout: 120_000 }, async () => {
  const { text } = await bundled({
    ...mainBuild(dist),
    entryPoints: [],
    stdin: {
      contents: `
        import * as releases from "./releases.ts";
        import { NewerSchemaError } from "@storytree/library";
        export { releases, NewerSchemaError };
      `,
      resolveDir: import.meta.dirname,
      sourcefile: "installed-app-update.test.ts",
      loader: "ts",
    },
  });
  const { releases, NewerSchemaError } = run(text, {
    app: { isPackaged: false, getAppPath: () => dist, commandLine: { hasSwitch: () => false }, once: () => {} },
  }) as {
    releases: {
      registerInstalledAppUpdate?: (options: { packaged: boolean; version: () => string; next: () => string | undefined }) => void;
    };
    NewerSchemaError: new (id: string, type: string, version: number, knownVersion: number) => Error;
  };
  const register = releases.registerInstalledAppUpdate ?? (() => {});
  const message = () => new NewerSchemaError("increment_1", "increment", 4, 3).message;
  const source = "record \"increment_1\" (increment) was written on schema version 4, which is newer than version 3, the newest increment version this code knows: it is refused rather than guessed at. The running code's distance from locally fetched origin/main is unknown. Update the storytree checkout with `git pull` and `pnpm install`; restart the MCP server from a current worktree if it is running.";
  register({ packaged: false, version: () => "0.3.3545", next: () => "0.3.3556" });
  assert.equal(message(), source, "an unpackaged run registers no installed-app update reader");

  let next: string | undefined = "0.3.3556";
  register({ packaged: true, version: () => "0.3.3545", next: () => next });
  const pending = message();
  next = undefined;
  const newest = message();
  assert.deepEqual(
    { pending, newest },
    {
      pending: "record \"increment_1\" (increment) was written on schema version 4, which is newer than version 3, the newest increment version this code knows: it is refused rather than guessed at. This installed storytree is version 0.3.3545; version 0.3.3556 is ready to install. Quit and reopen storytree to install the update.",
      newest: "record \"increment_1\" (increment) was written on schema version 4, which is newer than version 3, the newest increment version this code knows: it is refused rather than guessed at. This installed storytree is version 0.3.3545. Quit and reopen storytree to install the newest release.",
    },
  );
});

test("library 3.5 · the packaged main process registers the running version for newer-schema refusals before release polling starts", { timeout: 120_000 }, async () => {
  const { text } = await bundled({
    ...mainBuild(dist),
    entryPoints: [],
    stdin: {
      contents: `
        import "../door/main.ts";
        export { NewerSchemaError } from "@storytree/library";
      `,
      resolveDir: import.meta.dirname,
      sourcefile: "installed-app-main.test.ts",
      loader: "ts",
    },
  });
  const isolated = new Proxy(process, {
    get(target, property) {
      if (property === "argv") return [process.execPath, path.join(dist, "main.cjs"), "--quit"];
      if (property === "env") return { ...process.env, CI: "1", STORYTREE_HOME: dist };
      if (property === "on" || property === "once") return () => isolated;
      if (property === "platform") return "win32";
      if (property === "resourcesPath") return path.join(dist, "resources");
      const value = Reflect.get(target, property, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const exitCodes: unknown[] = [];
  const { NewerSchemaError } = run(text, {
    app: {
      isPackaged: true,
      getVersion: () => "0.3.3545",
      getAppPath: () => dist,
      setPath: () => {},
      disableDomainBlockingFor3DAPIs: () => {},
      commandLine: { appendSwitch: () => {}, hasSwitch: () => false },
      requestSingleInstanceLock: () => true,
      exit: (code: unknown) => { exitCodes.push(code); },
    },
  }, isolated) as {
    NewerSchemaError: new (id: string, type: string, version: number, knownVersion: number) => Error;
  };
  assert.deepEqual(exitCodes, [0]);
  assert.equal(
    new NewerSchemaError("increment_1", "increment", 4, 3).message,
    "record \"increment_1\" (increment) was written on schema version 4, which is newer than version 3, the newest increment version this code knows: it is refused rather than guessed at. This installed storytree is version 0.3.3545. Quit and reopen storytree to install the newest release.",
  );
});
