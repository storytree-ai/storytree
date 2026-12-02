import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { removeTemp } from "@storytree/test-waits";

export function fixture(t, files) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "unit-run-")));
  t.after(() => removeTemp(root));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), text);
  }
  return root;
}

export function captured() {
  const out = { text: "", stderr: "" };
  let finish;
  const closed = new Promise((resolve) => { finish = resolve; });
  return { out, closed, options: { stdio: ["ignore", "pipe", "pipe"], onSpawn: (child) => {
    child.stdout.on("data", (chunk) => (out.text += chunk));
    child.stderr.on("data", (chunk) => { out.text += chunk; out.stderr += chunk; });
    child.once("close", finish);
  } } };
}
