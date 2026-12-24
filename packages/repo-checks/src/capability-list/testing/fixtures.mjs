import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { removeTemp } from "@storytree/test-waits";

export function checkout(t) {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-"));
  t.after(() => removeTemp(root));
  const files = {
    "packages/till/src/capability.json": JSON.stringify({ exceptions: { "drawer.ts": "1 · The drawer", "receipt.ts": "2 · Receipts" } }),
    "packages/till/src/drawer.ts": "export const drawer = 1;\n",
    "packages/till/src/receipt.ts": "export const receipt = 2;\n",
    "packages/till/src/receipt.test.ts": "import { test } from \"node:test\";\ntest(\"2.1 a receipt is printed\", () => {});\n",
    "packages/till/src/helper.ts": "export const helper = 3;\n",
    "README.md": "readme\n",
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

export const tree = { stories: [{ id: "story-till", title: "The till", capabilities: [{ id: "cap-drawer", title: "1 · The drawer" }, { id: "cap-receipts", title: "2 · Receipts" }] }] };
export const survey = async () => ({ "story-till": { files: [{ path: "src/helper.ts", capability: "cap-drawer" }] } });

export const cloudBranch = "claude/compassionate-babbage-r9i7pv";

export function eventFile(t, payload) {
  const dir = mkdtempSync(path.join(tmpdir(), "capability-list-event-"));
  t.after(() => removeTemp(dir));
  const file = path.join(dir, "event.json");
  writeFileSync(file, JSON.stringify(payload));
  return file;
}

export const dependabotEvent = { pull_request: { body: "Bumps a package.", user: { login: "dependabot[bot]" } } };
export const personEvent = { pull_request: { body: "Fixes it.", user: { login: "a-person" } } };
