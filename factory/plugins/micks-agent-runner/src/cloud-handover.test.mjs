import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp, runNode } from "@storytree/test-waits";

const SESSION = "c69d4b7b-67ee-5d2f-9cb6-3b95bbbe0780";
const INCREMENT = "increment_5bda12cc22cb";
const BRANCH = "claude/cloud-lane-5bda12";
const HEAD = "8f4c2a19d6e7b03f51a9c84d2e6f7081b3a5c9de";

const REPO = { name: "storytree", full_name: "storytree-ai/storytree", owner: { login: "storytree-ai" } };
const PULL = { number: 41, state: "open", merged_at: null, head: { ref: BRANCH, sha: HEAD, repo: REPO }, base: { repo: REPO } };

const STAND_INS = {
  gh: `if (args.join(" ") === "api repos/storytree-ai/storytree/pulls/41") { console.log(${JSON.stringify(JSON.stringify(PULL))}); process.exit(0); }
process.stderr.write("gh: this stand-in answers nothing else\\n"); process.exit(1);`,
  git: `if (args.join(" ") !== "branch --show-current") process.exit(1);
console.log(${JSON.stringify(BRANCH)});`,
  pnpm: `if (args.join(" ").startsWith("-s storytree workspace hold ")) console.log("claims held for the pull request");`,
};

async function cloudContainer(t) {
  const root = await mkdtemp(join(tmpdir(), "cloud-handover-"));
  t.after(() => removeTemp(root));
  const home = join(root, "home"), bin = join(root, "bin"), log = join(root, "commands.log");
  await mkdir(home);
  await mkdir(bin);
  await writeFile(log, "");
  for (const [name, does] of Object.entries(STAND_INS)) {
    await writeFile(join(bin, name), `#!${process.execPath}
const args = process.argv.slice(2);
require("node:fs").appendFileSync(${JSON.stringify(log)}, JSON.stringify([${JSON.stringify(name)}, ...args]) + "\\n");
${does}
`, { mode: 0o755 });
  }
  const ran = async () => (await readFile(log, "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
  return { env: { HOME: home, PATH: bin, CLAUDE_CODE_SESSION_ID: SESSION }, ran };
}

test("39.7 · with no ssh and no pool configuration of its own, the shipped hand-over puts the increment on an event wait for the pull request and holds the session's claims through the library, says the box's watcher takes it, and exits 0", { skip: process.platform === "win32" && "platform:posix: the stand-in commands are shebang scripts, and a cloud container is Linux" }, async (t) => {
  const { env, ran } = await cloudContainer(t);
  const script = fileURLToPath(new URL("./watch.mjs", import.meta.url));
  const cwd = fileURLToPath(new URL("../../../..", import.meta.url));

  const { status, stdout, stderr } = await runNode([script, "handover", "41", INCREMENT], { cwd, env, timeout: 60_000 });

  const text = `${stdout}${stderr}`;
  assert.equal(status, 0, text);
  assert.match(stdout, /could not reach the pool's watcher over ssh: spawn ssh ENOENT; handed over through the library instead\./, text);
  assert.match(stdout, new RegExp(`PR #41: ${INCREMENT} waits on it until it merges; the box's watcher takes it at its next look\\.`), text);
  assert.match(stdout, /claims held for the pull request/, text);

  const library = (await ran()).filter(([name]) => name === "pnpm").map(([, ...args]) => args);
  const preflight = library.shift();
  assert.deepEqual(preflight, ["-s", "storytree", "health", "contracts", INCREMENT, "--commit", HEAD]);
  assert.equal(library.length, 2, `${text}\n${JSON.stringify(library)}`);
  const [wait, hold] = library;
  assert.deepEqual(wait.slice(0, 9), ["-s", "storytree", "arc", "increment", "wait", INCREMENT, "--for", "event", "--note"]);
  assert.match(wait[9], new RegExp(`^PR #41 is open and green and handed to the [^,]*watcher through the library by session ${SESSION}, `));
  assert.deepEqual(hold, ["-s", "storytree", "workspace", "hold", "41", "--holder", SESSION, "--branch", BRANCH, "--increment", INCREMENT]);
});
