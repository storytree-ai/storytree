import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import * as capabilityList from "./capability-list.mjs";
import { importRewritesOnly } from "./capability-list.mjs";

function repoWithManifests(t, files) {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-manifest-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const write = (each) => {
    for (const [file, text] of Object.entries(each)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  git("init", "-q", "-b", "main");
  write(files.base);
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write(files.branch ?? {});
  return root;
}

test("4.1 a package.json in the branch's working tree that is not valid JSON fails the import-rewrite read with an error naming its repo-relative path and saying it is not valid JSON, and is not skipped", (t) => {
  const root = repoWithManifests(t, {
    base: { "packages/till/package.json": JSON.stringify({ name: "@x/till" }), "packages/till/src/a.ts": "export const a = 1;\n" },
    branch: { "packages/broken/package.json": "{ \"name\": \"@x/broken\", ", "packages/till/src/a.ts": "export const a = 2;\n" },
  });
  assert.throws(() => importRewritesOnly(root, ["packages/till/src/a.ts"]), (error) => error instanceof Error && /packages\/broken\/package\.json/.test(error.message) && /not valid JSON/.test(error.message));
});

test("4.1 a package.json in the merge base's revision that is not valid JSON fails the import-rewrite read with an error naming its repo-relative path and saying it is not valid JSON, and is not skipped", (t) => {
  const root = repoWithManifests(t, {
    base: { "apps/broken/package.json": "{ not json", "packages/till/package.json": JSON.stringify({ name: "@x/till" }), "packages/till/src/a.ts": "export const a = 1;\n" },
    branch: { "apps/broken/package.json": JSON.stringify({ name: "@x/broken" }), "packages/till/src/a.ts": "export const a = 2;\n" },
  });
  assert.throws(() => importRewritesOnly(root, ["packages/till/src/a.ts"]), (error) => error instanceof Error && /apps\/broken\/package\.json/.test(error.message) && /not valid JSON/.test(error.message));
});

test("4.1 a file whose only change rewrites an import of a package the branch renames changes no capability", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-rename-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const write = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  git("init", "-q", "-b", "main");
  write({
    "packages/agent-link/package.json": JSON.stringify({ name: "@x/agent-link" }),
    "packages/till/src/drawer.ts": "import { link } from \"@x/agent-link/sessions\";\nexport const drawer = link;\n",
    "packages/till/src/receipt.ts": "import { link } from '@x/agent-link';\nexport const receipt = link;\n",
    "packages/till/src/helper.ts": "import { a } from \"./a\";\nexport const helper = a;\n",
    "packages/till/src/stamp.ts": "import { link } from \"@x/agent-link\";\nexport const stamp = link;\n",
  });
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("mv", "packages/agent-link", "packages/session-management");
  write({
    "packages/session-management/package.json": JSON.stringify({ name: "@x/session-management" }),
    "packages/till/src/drawer.ts": "import { link } from \"@x/session-management/sessions\";\nexport const drawer = link;\n",
    "packages/till/src/receipt.ts": "import { link } from '@x/session-management';\nexport const receipt = link;\n",
    "packages/till/src/helper.ts": "import { a } from \"./b\";\nexport const helper = a;\n",
    "packages/till/src/stamp.ts": "import { link } from \"@x/session-management\";\nexport const stamp = link + 1;\n",
    "packages/till/src/new.ts": "import { link } from \"@x/session-management\";\n",
  });
  const changed = ["packages/till/src/drawer.ts", "packages/till/src/receipt.ts", "packages/till/src/helper.ts", "packages/till/src/stamp.ts", "packages/till/src/new.ts"];
  assert.deepEqual([...importRewritesOnly(root, changed)].sort(), ["packages/till/src/drawer.ts", "packages/till/src/receipt.ts"],
    "a rewritten import of an unrenamed module, a rewrite with another change, and a new file each still change their capability");
});

test("4.1 a file whose only change rewrites an import of a plugin package the branch renames under factory/plugins/ changes no capability, in a package or in a plugin", (t) => {
  const git = (root, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const root = repoWithManifests(t, {
    base: {
      "factory/plugins/megaphone/package.json": JSON.stringify({ name: "@x/megaphone" }),
      "packages/till/src/drawer.ts": "import { hail } from \"@x/megaphone/blare\";\nexport const drawer = hail;\n",
      "packages/till/src/stamp.ts": "import { hail } from \"@x/megaphone\";\nexport const stamp = hail;\n",
      "factory/plugins/lantern/src/signal.ts": "import { hail } from '@x/megaphone';\nexport const signal = hail;\n",
    },
  });
  git(root, "mv", "factory/plugins/megaphone", "factory/plugins/foghorn");
  writeFileSync(path.join(root, "factory/plugins/foghorn/package.json"), JSON.stringify({ name: "@x/foghorn" }));
  writeFileSync(path.join(root, "packages/till/src/drawer.ts"), "import { hail } from \"@x/foghorn/blare\";\nexport const drawer = hail;\n");
  writeFileSync(path.join(root, "packages/till/src/stamp.ts"), "import { hail } from \"@x/foghorn\";\nexport const stamp = hail + 1;\n");
  writeFileSync(path.join(root, "factory/plugins/lantern/src/signal.ts"), "import { hail } from '@x/foghorn';\nexport const signal = hail;\n");
  const changed = ["packages/till/src/drawer.ts", "packages/till/src/stamp.ts", "factory/plugins/lantern/src/signal.ts"];
  assert.deepEqual([...importRewritesOnly(root, changed)].sort(), ["factory/plugins/lantern/src/signal.ts", "packages/till/src/drawer.ts"]);
});

test("4.1 a file whose only change rewrites a relative import to follow a file the branch moves changes no capability", (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "capability-list-move-"));
  t.after(() => removeTemp(root));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd: root, stdio: "pipe" });
  const write = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
  };
  git("init", "-q", "-b", "main");
  write({
    "packages/till/src/decisions/supersede.test.ts": "import { librarian } from \"../librarian/index.js\";\nexport const supersede = librarian;\n",
    "packages/till/src/decisions/wrong.test.ts": "import { librarian } from \"../librarian/index.js\";\nexport const wrong = librarian;\n",
    "packages/till/src/librarian/index.ts": "export const librarian = 1;\n",
    "packages/till/src/librarian/other.ts": "export const other = 2;\n",
    "packages/till/src/a.ts": "export const a = 1;\n",
    "packages/till/src/b.ts": "export const b = 2;\n",
    "packages/till/src/c.ts": "export const c = 3;\n",
    "packages/till/src/follows.ts": "import { a } from \"./a.js\";\nexport const follows = a;\n",
    "packages/till/src/elsewhere.ts": "import { b } from \"./b.js\";\nexport const elsewhere = b;\n",
    "packages/till/src/extra.ts": "import { a } from \"./a.js\";\nexport const extra = a;\n",
  });
  git("add", "-A");
  git("commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  mkdirSync(path.join(root, "packages/till/src/knowledge/decisions"), { recursive: true });
  mkdirSync(path.join(root, "packages/till/src/moved"), { recursive: true });
  git("mv", "packages/till/src/decisions/supersede.test.ts", "packages/till/src/knowledge/decisions/supersede.test.ts");
  git("mv", "packages/till/src/decisions/wrong.test.ts", "packages/till/src/knowledge/decisions/wrong.test.ts");
  git("mv", "packages/till/src/a.ts", "packages/till/src/moved/a.ts");
  write({
    "packages/till/src/knowledge/decisions/supersede.test.ts": "import { librarian } from \"../../librarian/index.js\";\nexport const supersede = librarian;\n",
    "packages/till/src/knowledge/decisions/wrong.test.ts": "import { librarian } from \"../../librarian/other.js\";\nexport const wrong = librarian;\n",
    "packages/till/src/follows.ts": "import { a } from \"./moved/a.js\";\nexport const follows = a;\n",
    "packages/till/src/elsewhere.ts": "import { b } from \"./c.js\";\nexport const elsewhere = b;\n",
    "packages/till/src/extra.ts": "import { a } from \"./moved/a.js\";\nexport const extra = a + 1;\n",
  });
  const changed = [
    "packages/till/src/knowledge/decisions/supersede.test.ts",
    "packages/till/src/knowledge/decisions/wrong.test.ts",
    "packages/till/src/follows.ts",
    "packages/till/src/elsewhere.ts",
    "packages/till/src/extra.ts",
  ];
  assert.deepEqual([...importRewritesOnly(root, changed)].sort(), ["packages/till/src/follows.ts", "packages/till/src/knowledge/decisions/supersede.test.ts"],
    "a moved importer and an unmoved importer of a moved file each change no capability; a specifier pointed at a file nothing moved to, and a rewrite with another change, still do");
});

test("4.1 the door's text reader gives a file as the working tree holds it, or as the merge base held it once the branch deleted it, and its base reader gives the merge base's text, or undefined for a file the merge base never held", (t) => {
  const root = repoWithManifests(t, { base: { "packages/till/kept.json": "kept at base", "packages/till/gone.json": "gone at base" }, branch: { "packages/till/kept.json": "kept on branch" } });
  rmSync(path.join(root, "packages/till/gone.json"));
  const text = capabilityList.textReader(root);
  assert.equal(text("packages/till/kept.json"), "kept on branch");
  assert.equal(text("packages/till/gone.json"), "gone at base");
  const base = capabilityList.baseReader(root);
  assert.equal(base("packages/till/kept.json"), "kept at base");
  assert.equal(base("packages/till/new.json"), undefined);
});
