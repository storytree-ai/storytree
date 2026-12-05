import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

export const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));

export function workspace(t, { rootDeps = {}, packages }) {
  const root = mkdtempSync(path.join(tmpdir(), "test-scope-"));
  t.after(() => removeTemp(root));
  write(root, "package.json", JSON.stringify({ name: "root", private: true, devDependencies: rootDeps }));
  for (const [dir, { name, deps = [], files = {}, manifest = {} }] of Object.entries(packages)) {
    const dependencies = Object.fromEntries(deps.map((dep) => [dep, "workspace:*"]));
    write(root, `${dir}/package.json`, JSON.stringify({ name, dependencies, ...manifest }));
    for (const [file, text] of Object.entries(files)) write(root, `${dir}/${file}`, text);
  }
  return root;
}

export function write(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), text);
}

export function git(root, ...args) {
  return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd: root,
    encoding: "utf8",
  });
}

export function fixture(t) {
  return workspace(t, {
    rootDeps: { "@x/pg": "workspace:*" },
    packages: {
      "packages/library": { name: "@x/library", files: { "src/a.test.ts": "" } },
      "packages/agent-link": { name: "@x/agent-link", deps: ["@x/library"], files: { "src/b.test.ts": "" } },
      "packages/cli": { name: "@x/cli", deps: ["@x/agent-link"], files: { "src/c.test.ts": "" } },
      "packages/forest": { name: "@x/forest", deps: ["@x/library"], files: { "src/d.test.ts": "" } },
      "packages/pg": { name: "@x/pg", files: { "src/e.test.ts": "" } },
      "apps/desktop": { name: "@x/desktop", deps: ["@x/forest"], files: { "src/f.test.ts": "" } },
    },
  });
}
