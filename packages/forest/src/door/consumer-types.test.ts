import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const forest = fileURLToPath(new URL("../../", import.meta.url));
const tsc = fileURLToPath(new URL("./bin/tsc", import.meta.resolve("typescript/package.json")));
const AT_ONCE = Math.min(4, availableParallelism());

interface Manifest {
  exports: Record<string, string>;
}

async function typecheckAlone(file: string, config: string): Promise<string> {
  await writeFile(
    config,
    JSON.stringify({
      extends: join(forest, "tsconfig.json"),
      compilerOptions: { typeRoots: [join(forest, "node_modules", "@types")] },
      include: [],
      files: [join(forest, file)],
    }),
  );
  return new Promise((done) => {
    execFile(process.execPath, [tsc, "-p", config, "--pretty", "false"], { cwd: forest, windowsHide: true }, (error, stdout, stderr) => {
      done(error === null ? "" : `${stdout}${stderr}`.trim() || error.message);
    });
  });
}

test("8.2 · a program whose only import is any one code entry of the forest's package.json typechecks with no error under the repository's compiler options", async (t) => {
  const manifest = JSON.parse(await readFile(join(forest, "package.json"), "utf8")) as Manifest;
  const entries = Object.entries(manifest.exports).filter(([, file]) => !file.endsWith(".css"));
  assert.notEqual(entries.length, 0, "package.json exports code entries to check");

  const scratch = await mkdtemp(join(tmpdir(), "forest-consumer-"));
  t.after(() => removeTemp(scratch));

  const reports: string[] = [];
  const waiting = [...entries.entries()];
  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
        const [at, [entry, file]] = next;
        const errors = await typecheckAlone(file, join(scratch, `${at}.json`));
        if (errors !== "") reports[at] = `${entry}:\n${errors}`;
      }
    }),
  );

  assert.equal(reports.filter(Boolean).join("\n\n"), "", "each entry typechecks as a program's only import");
});
