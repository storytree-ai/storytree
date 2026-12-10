import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import type { AnnotatedTree } from "@storytree/library";

import { declaredCapabilities, isCode, readsCode } from "./storytree-hook.js";

test("18.3 the hook command setup registers places an edited file in its capability by the map's rule: its capability.json's exception or capability, or a test file's one numbered capability, never by an opening \"Capability N · …\" header or by the survey's inference; an edited capability.json is placed on the capability it declares and each its exceptions name", async () => {
  const tree = { arcs: [], stories: [{ id: "story_1", title: "Visitor can sign up", capabilities: [{ id: "cap_form", title: "1 · Email form" }, { id: "cap_reset", title: "2 · Password reset" }] }] } as unknown as AnnotatedTree;
  const src = "packages/visitor-can-sign-up/src";
  const texts: Record<string, string> = {
    [`${src}/capability.json`]: JSON.stringify({ exceptions: { "form.ts": "1 · Email form" } }),
    [`${src}/form.ts`]: "export const form = 1;\n",
    [`${src}/headed.ts`]: "/**\n * Capability 1 · Email form: the form.\n */\nexport const headed = 1;\n",
    [`${src}/headline.ts`]: "#!/usr/bin/env node\n// Capability 2 · Password reset\nexport const headline = 1;\n",
    [`${src}/reset.test.ts`]: 'import { test } from "node:test";\ntest("2.1 a reset link is sent", () => {});\n',
    [`${src}/notes.ts`]: 'import { form } from "./form.js";\nexport const notes = form;\n',
    [`${src}/reset/capability.json`]: JSON.stringify({ capability: "2 · Password reset", exceptions: { "mail.ts": "1 · Email form", "sms.ts": "1 · Email form" } }),
    [`${src}/reset/link.ts`]: "export const link = 1;\n",
    [`${src}/reset/mail.ts`]: "export const mail = 1;\n",
    "packages/elsewhere/src/other.ts": "/**\n * Capability 1 · Email form\n */\n",
  };
  const placed = await declaredCapabilities("/nowhere", Object.keys(texts), tree, (file) => texts[file]!);
  assert.deepEqual(Object.fromEntries(placed), {
    [`${src}/capability.json`]: ["cap_form"],
    [`${src}/form.ts`]: "cap_form",
    [`${src}/reset.test.ts`]: "cap_reset",
    [`${src}/reset/capability.json`]: ["cap_reset", "cap_form"],
    [`${src}/reset/link.ts`]: "cap_reset",
    [`${src}/reset/mail.ts`]: "cap_form",
  });
});

test("18.3 given an edited capability.json's text before the edit, the hook command setup registers places it only on the capabilities of the entries the edit changed, old and new, and on none when no entry changed", async () => {
  const tree = { arcs: [], stories: [{ id: "story_1", title: "Visitor can sign up", capabilities: [{ id: "cap_form", title: "1 · Email form" }, { id: "cap_reset", title: "2 · Password reset" }, { id: "cap_mail", title: "3 · Mail" }] }] } as unknown as AnnotatedTree;
  const json = "packages/visitor-can-sign-up/src/capability.json";
  const now = JSON.stringify({ capability: "1 · Email form", exceptions: { "mail.ts": "3 · Mail", "reset.ts": "3 · Mail", "sms.ts": "2 · Password reset" } });
  const placedWith = async (before: string | undefined, text = now) => (await declaredCapabilities("/nowhere", [json], tree, () => text, () => before)).get(json);

  assert.deepEqual(await placedWith(JSON.stringify({ capability: "1 · Email form", exceptions: { "mail.ts": "3 · Mail", "reset.ts": "2 · Password reset", "sms.ts": "2 · Password reset" } })), ["cap_reset", "cap_mail"], "one exception's value changed: its old and new capability, not the default's or the unchanged entries'");
  assert.equal(await placedWith(now), undefined, "no entry changed: no capability");
  assert.deepEqual(await placedWith(JSON.stringify({ capability: "2 · Password reset", exceptions: { "mail.ts": "3 · Mail", "reset.ts": "3 · Mail", "sms.ts": "2 · Password reset" } })), ["cap_reset", "cap_form"], "the default line changed: the old and new default's capability");
  assert.deepEqual(await placedWith(undefined), ["cap_form", "cap_mail", "cap_reset"], "a file with no text before has every entry changed");
});

test("18.7 the hook command setup registers tells the gate which edited files are in a language the map reads, so storytree draws them from their imports (ADR-1324)", async () => {
  assert.deepEqual(await Promise.all(["app/routes.ts", "pkg/module.py", "lib/index.mjs", "cmd/tool.go", "README.md"].map(readsCode)), [true, true, true, false, false]);
});

test("18.7 the hook command setup registers tells the gate which edited files are code at all, in any language the code survey knows whether the map reads it or not, so only those are guarded (ADR-1392)", async () => {
  const files = ["app/routes.ts", "pkg/module.py", "lib/index.mjs", "cmd/tool.go", "src/lib.rs", "README.md", "package.json", "Dockerfile", "docs/guide.md"];
  assert.deepEqual(Object.fromEntries(await Promise.all(files.map(async (file) => [file, await isCode(file)] as const))), {
    "app/routes.ts": true, "pkg/module.py": true, "lib/index.mjs": true, "cmd/tool.go": true, "src/lib.rs": true,
    "README.md": false, "package.json": false, Dockerfile: false, "docs/guide.md": false,
  });
});

test("18.4 with Session management switched off on this computer, the hook command setup registers runs none of its work: it prints and records nothing, where switched on it records its time", { timeout: 60_000 }, async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "storytree-hook-off-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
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
