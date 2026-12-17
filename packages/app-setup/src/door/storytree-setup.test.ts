import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { removeTemp } from "@storytree/test-waits";

const listing = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf8" }).sort();

test("19.4 · storytree-setup given a word other than install or remove, or none, prints its usage and exits 2, changing nothing", { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-setup-usage-"));
  t.after(() => removeTemp(dir));
  const entry = fileURLToPath(new URL("./storytree-setup.ts", import.meta.url));
  const home = path.join(dir, "home");
  const bin = path.join(home, "bin");
  mkdirSync(bin, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    STORYTREE_HOME: path.join(home, ".storytree"),
    CODEX_HOME: path.join(home, ".codex"),
    CLAUDE_CONFIG_DIR: path.join(home, ".claude"),
    PI_CODING_AGENT_DIR: path.join(home, ".pi", "agent"),
    PATH: bin,
    Path: bin,
  };
  const before = listing(home);
  const run = async (...words: string[]): Promise<{ code: number | undefined; stderr: string; stdout: string }> => {
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, ["--import", import.meta.resolve("tsx"), entry, ...words], { cwd: dir, env, timeout: 30_000 });
      return { code: 0, stdout, stderr };
    } catch (error) {
      const failed = error as { code?: number; stdout: string; stderr: string };
      return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr };
    }
  };
  for (const words of [["frobnicate"], []]) {
    const ran = await run(...words);
    const label = `given ${words.length === 0 ? "no word" : `"${words[0]}"`}`;
    assert.equal(ran.code, 2, `${label}: exits 2 (stderr: ${ran.stderr})`);
    assert.match(ran.stderr, /usage: storytree-setup install \| remove/, label);
    assert.equal(ran.stdout, "", `${label}: prints nothing on stdout`);
    assert.deepEqual(listing(home), before, `${label}: the home is as it was`);
  }
});
