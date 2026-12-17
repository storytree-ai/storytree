import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { removeTemp } from "@storytree/test-waits";

test("19.3 · With Session management switched off on this computer, the hook command setup registers runs none of its work: it prints and records nothing, where switched on it records its time", { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-hook-off-"));
  t.after(() => removeTemp(dir));
  const entry = fileURLToPath(new URL("./storytree-hook.ts", import.meta.url));
  const hookIn = async (partsOff: readonly string[]): Promise<{ stdout: string; home: string[] }> => {
    const home = mkdtempSync(path.join(dir, "home-"));
    writeFileSync(path.join(home, "settings.json"), JSON.stringify({ "parts-off": partsOff }));
    const child = promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"), entry, "claude-code"], { cwd: dir, env: { ...process.env, STORYTREE_HOME: home }, timeout: 30_000 });
    child.child.stdin!.end(JSON.stringify({ hook_event_name: "SessionEnd", session_id: "session-off", cwd: dir }));
    const { stdout } = await child;
    return { stdout, home: readdirSync(home).sort() };
  };
  assert.deepEqual(await hookIn(["session-management"]), { stdout: "", home: ["settings.json"] });
  assert.ok((await hookIn(["forest"])).home.includes("hook-times.jsonl"), "switched on, it runs and records how long it took");
});
