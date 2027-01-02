import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

import { pgPoolOutsideLibraryProblems, pgPoolOutsideLibraryRepoProblems } from "./pg-pool-outside-library.mjs";
import { RULES } from "./index.mjs";

const FILE = "packages/leases/src/index.ts";
const messages = (text) => pgPoolOutsideLibraryProblems(FILE, text.join("\n"));

const OFFENDING = [
  `import pg from "pg";`,
  `const config = { max: 1, connectionTimeoutMillis: 2000 };`,
  `const fromPg = new pg.Pool(config);`,
  `const fromImport = new Pool({ max: 1 });`,
  `const fromNamespace = new database.Pool(config);`,
];

const ACCEPTED = [
  `const waiting = new (slotWaiting(base))({ max: 1, connectionTimeoutMillis: 2000 });`,
  `const client = new pg.Client(config);`,
  `const other = new OtherPool(config);`,
  `const poolType = pg.Pool;`,
  `const made = newPool(config, base);`,
  `const unconstructed = Pool(config);`,
];

test("14.14 · pnpm lint's pg-pool-outside-library rule refuses new pg.Pool(, new Pool( and new <name>.Pool( with the exact file, line, newPool remedy, missing slot wait, queue-timeout consequence and escape_3d243a739589; slotWaiting construction, other constructors and pool mentions without construction pass", () => {
  const names = RULES.map(({ name }) => name);
  assert.ok(names.includes("pg-pool-outside-library"), names.join(", "));
  assert.equal(names[names.indexOf("kill-wait") + 1], "pg-pool-outside-library");
  assert.equal(RULES.find(({ name }) => name === "pg-pool-outside-library").problems, pgPoolOutsideLibraryRepoProblems);

  assert.deepEqual(messages(OFFENDING), [
    "packages/leases/src/index.ts:3 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)",
    "packages/leases/src/index.ts:4 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)",
    "packages/leases/src/index.ts:5 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)",
  ]);
  assert.deepEqual(messages(ACCEPTED), []);
});

test("14.14 · pgPoolOutsideLibraryRepoProblems reads only tracked non-test .js, .mjs, .ts and .tsx files under packages/ and apps/: each tracked source construction is one exact problem, while an untracked source, test and spec files, a non-source file and a source outside those roots are none", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "pg-pool-outside-library-"));
  t.after(() => removeTemp(root));
  const files = {
    "apps/desktop/src/pool.js": `const config = {};\nconst pool = new pg.Pool(config);\n`,
    "apps/desktop/src/pool.mjs": `const pool = new Pool(config);\n`,
    "apps/desktop/src/pool.spec.mjs": `const pool = new pg.Pool(config);\n`,
    "packages/kept/docs/pool.md": `const pool = new pg.Pool(config);\n`,
    "packages/kept/src/pool.test.ts": `const pool = new Pool(config);\n`,
    "packages/leases/src/pool.ts": `const config = {};\nconst before = true;\nconst pool = new pg.Pool(config);\n`,
    "packages/leases/src/pool.tsx": `const pool = new database.Pool(config);\n`,
    "packages/loose/src/pool.ts": `const pool = new Pool(config);\n`,
    "scripts/pool.mjs": `const pool = new pg.Pool(config);\n`,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "--", "apps/desktop/src/pool.js", "apps/desktop/src/pool.mjs", "apps/desktop/src/pool.spec.mjs", "packages/kept/docs/pool.md", "packages/kept/src/pool.test.ts", "packages/leases/src/pool.ts", "packages/leases/src/pool.tsx", "scripts/pool.mjs"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });

  assert.deepEqual(await pgPoolOutsideLibraryRepoProblems(root), [
    "apps/desktop/src/pool.js:2 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)",
    "apps/desktop/src/pool.mjs:1 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)",
    "packages/leases/src/pool.ts:3 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)",
    "packages/leases/src/pool.tsx:1 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)",
  ]);
});

test("14.14 · this repository's tracked sources construct pg pools only through the library's slot-waiting newPool: pnpm lint's pg-pool-outside-library rule finds no problem in them", async () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
  assert.deepEqual(await pgPoolOutsideLibraryRepoProblems(root), []);
});

test("14.18 · pnpm lint's pg-pool-outside-library rule reports a breach in a tracked source file under factory/plugins/ as it does one under packages/", async (t) => {
  const OFFENDS = "const pool = new pg.Pool(config);\n";
  const root = mkdtempSync(path.join(tmpdir(), "pg-pool-factory-"));
  t.after(() => removeTemp(root));
  const files = {
    "factory/plugins/voice/src/held.mjs": OFFENDS,
    "factory/plugins/voice/src/held.test.mjs": OFFENDS,
    "factory/plugins/voice/src/loose.mjs": OFFENDS,
    "docs/factory/plugins/voice/src/held.mjs": OFFENDS,
    "packages/x/src/held.mjs": OFFENDS,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "--", ...Object.keys(files).filter((file) => !file.endsWith("/loose.mjs"))], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });

  const opens = (file) => `${file}:1 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)`;
  assert.deepEqual((await pgPoolOutsideLibraryRepoProblems(root)).sort(), [opens("factory/plugins/voice/src/held.mjs"), opens("packages/x/src/held.mjs")]);
});

test("14.21 · pgPoolOutsideLibraryRepoProblems returns exactly the kept source's problem when another tracked offending source is deleted from disk and the deletion is not staged", async (t) => {
  const root = mkdtempSync(path.join(tmpdir(), "pg-pool-deleted-"));
  t.after(() => removeTemp(root));
  const offending = "const pool = new pg.Pool(config);\n";
  for (const file of ["apps/desktop/src/gone.ts", "packages/kept/src/pool.ts"]) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), offending);
  }
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("git", ["add", "-A"], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
  rmSync(path.join(root, "apps/desktop/src/gone.ts"));

  assert.deepEqual(await pgPoolOutsideLibraryRepoProblems(root), [
    "packages/kept/src/pool.ts:1 opens a pg pool outside the library's slot-waiting pool (newPool in packages/library/src/project/shared/server.ts); a pool made elsewhere has no slot wait, and its queue timeout reads as the library unreachable (escape_3d243a739589)",
  ]);
});
