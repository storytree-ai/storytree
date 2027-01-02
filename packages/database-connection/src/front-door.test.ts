import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const PAGE = `
import { ConnectionError, isUnreachable, LIBRARY_UNREACHABLE, saysUnreachable } from "@storytree/database-connection/connection-error";

export const told = [
  isUnreachable(new ConnectionError("unreachable", "no route to the library")),
  isUnreachable(new ConnectionError("password", "the saved password was refused")),
  saysUnreachable(new Error(LIBRARY_UNREACHABLE + ": no route")),
];
`;

test("1.1 · a browser page importing the connection's failure words alone loads no Postgres driver and no Node module", async () => {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const built = await build({
    absWorkingDir: root,
    stdin: { contents: PAGE, resolveDir: root, loader: "ts" },
    bundle: true,
    platform: "browser",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
  });

  assert.deepEqual(Object.keys(built.metafile.inputs).sort(), ["<stdin>", "src/reach/connection-error.ts"]);
  const page = (await import(`data:text/javascript,${encodeURIComponent(built.outputFiles[0]!.text)}`)) as { told: boolean[] };
  assert.deepEqual(page.told, [true, false, true]);
});
