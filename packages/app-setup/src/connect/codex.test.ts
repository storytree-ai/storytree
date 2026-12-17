import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { withTempDir } from "@storytree/project-and-caller/testing/folders";

import { fakeTool } from "../testing/homes.js";
import { desktopCodex, installedCodexVersion, runsElevated } from "./codex.js";

test("2.21 the Codex version connecting reads is the one Codex on the PATH says (on Windows its npm .cmd, which only a shell runs), else the desktop app's CLI's, and none where no Codex answers", async () => {
  await withTempDir(async (dir) => {
    const bin = path.join(dir, "bin");
    const codexHome = path.join(dir, ".codex");
    const localAppData = path.join(dir, "AppData", "Local");
    for (const folder of [bin, codexHome, localAppData]) mkdirSync(folder, { recursive: true });
    const options = { path: bin, waitMs: 10_000, codexHome, localAppData, applications: [] };
    assert.equal(installedCodexVersion(options), undefined);

    const desktop = path.join(localAppData, "OpenAI", "Codex", "bin", "3f2a9c", "codex.exe");
    mkdirSync(path.dirname(desktop), { recursive: true });
    if (process.platform === "win32") copyFileSync(process.execPath, desktop);
    else symlinkSync(process.execPath, desktop);
    spawnSync(desktop, ["--version"], { encoding: "utf8", windowsHide: true });
    assert.equal(installedCodexVersion(options), process.versions.node);

    if (process.platform === "win32") writeFileSync(path.join(bin, "codex.cmd"), "@echo codex-cli 0.150.2\r\n");
    else {
      writeFileSync(path.join(bin, "codex"), "#!/bin/sh\necho codex-cli 0.150.2\n");
      chmodSync(path.join(bin, "codex"), 0o755);
    }
    assert.equal(installedCodexVersion(options), "0.150.2");
  });
});

test("2.6 asked with no options, the administrator probe never reads a cut-short whoami as not an administrator: it reads what a generous wait reads, or says it could not tell", {
  skip: process.platform !== "win32" && "platform:win32: only Windows has an administrator token to read; elsewhere it is never so",
}, async () => {
  const asked = await runsElevated();
  assert.ok([await runsElevated({ waitMs: 30_000 }), "could not tell"].includes(asked), `the default wait read ${String(asked)}`);
});

test("2.6 a whoami that does not answer within the wait reads as could not tell, never as not an administrator; one that answers in time reads its token", {
  skip: process.platform !== "win32" && "platform:win32: only Windows has an administrator token to read; elsewhere it is never so",
}, async () => {
  await withTempDir(async (dir) => {
    const bin = path.join(dir, "bin");
    mkdirSync(bin);
    fakeTool(bin, "whoami", { "/groups /fo csv": { out: '"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""', code: 0 } }, 3);
    assert.equal(await runsElevated({ path: bin, waitMs: 500 }), "could not tell");
    assert.equal(await runsElevated({ path: bin, waitMs: 20_000 }), true);
    fakeTool(bin, "whoami", { "/groups /fo csv": { out: '"Mandatory Label\\High Mandatory Level","Label","S-1-16-12288",""', code: 0 } }, 1);
    assert.equal(await runsElevated({ path: bin }), true, "the default wait lets a whoami that answers after a second finish");
  });
});

test("2.13 the Codex command a user's config.toml names is read from the folder CODEX_HOME names, and from ~/.codex when it is not set", async (t) => {
  const kept = { CODEX_HOME: process.env.CODEX_HOME, HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  t.after(() => {
    for (const [name, value] of Object.entries(kept)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
  });
  await withTempDir(async (dir) => {
    const user = path.join(dir, "user");
    const custom = path.join(dir, "custom codex");
    for (const folder of [path.join(user, ".codex"), custom]) mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(custom, "config.toml"), 'CODEX_CLI_PATH = "/custom/codex"\n');
    writeFileSync(path.join(user, ".codex", "config.toml"), 'CODEX_CLI_PATH = "/user/codex"\n');
    process.env.HOME = user;
    process.env.USERPROFILE = user;
    const options = { localAppData: undefined, applications: [] };

    process.env.CODEX_HOME = custom;
    assert.deepEqual(desktopCodex(options), ["/custom/codex"]);
    delete process.env.CODEX_HOME;
    assert.deepEqual(desktopCodex(options), ["/user/codex"]);
  });
});
