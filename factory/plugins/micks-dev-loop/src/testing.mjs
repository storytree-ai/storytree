import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { gateSteps } from "./gate-steps.mjs";
import { reach } from "./reach.mjs";

export const storytree = process.env.STORYTREE_CHECKOUT ??= path.resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

export const { removeTemp } = await reach(storytree, "@storytree/test-waits", ["@storytree/base-dev-loop"]);

export function checkout(t, files = {}, branch = "main") {
  const root = mkdtempSync(path.join(tmpdir(), "micks-dev-loop-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  };
  for (const [file, text] of Object.entries({ "README.md": "a checkout\n", ...files })) write(file, text);
  git("init", "-q", "-b", branch);
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return { root, git, write };
}

export async function gate(root, run = () => 0, flags = {}) {
  const { runGate } = await reach(storytree, "@storytree/base-dev-loop");
  const calls = [];
  const output = [];
  const steps = async () => ({ parts: gateSteps, owners: gateSteps.map(() => "micks-dev-loop"), graph: {} });
  const code = await runGate({ root, steps, partsOff: () => [], standIns: () => ({ plugins: {} }), flags, run: async (step, options) => (calls.push(step), run(step, options)), log: (line) => output.push(line) });
  return { code, calls: calls.filter((step) => step.startsWith("check:")), table: output.at(-1) };
}
