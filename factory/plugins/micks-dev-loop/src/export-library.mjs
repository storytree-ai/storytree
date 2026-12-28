import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { exportLibrary } from "./library-export.mjs";
import { reach } from "./reach.mjs";
const PROJECT = "storytree";
const OUT = "library-export";
const COMMAND = "pnpm library:export";

let server;

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.once("SIGINT", () => {
    console.error("\nexport: interrupted; stopping Postgres");
    void (server?.stop() ?? Promise.resolve()).finally(() => process.exit(130));
  });
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`\nexport: ${error.stack ?? error.message}`);
      process.exitCode = 1;
    },
  );
}

async function main() {
  const root = process.cwd();
  const { connect } = await reach(root, "@storytree/library");
  const { readLibrary, storytreeHome } = await reach(root, "@storytree/project-and-caller", ["@storytree/repo-checks/library-server"]);
  const { settingLibraryServer } = await reach(root, "@storytree/repo-checks/library-server");
  server = await settingLibraryServer(COMMAND, { setting: readLibrary(storytreeHome()), writes: false });

  let printed;
  let storytree;
  try {
    storytree = await connect(server.where);
    if (!(await storytree.listProjects()).includes(PROJECT)) {
      console.error(`\nThe library has no project "${PROJECT}". Restore it from a snapshot with \`pnpm library:restore\`.`);
      return 1;
    }
    const library = await storytree.openProject(PROJECT);
    try {
      printed = await exportLibrary(library);
    } finally {
      await library.close();
    }
  } finally {
    await storytree?.close();
    await server.stop();
  }

  writeExport(printed, path.join(root, OUT));
  console.log(`\nprinted ${printed.size} files into ${OUT}/: read-only copies; the library is the one copy`);
  return 0;
}

export function writeExport(printed, out) {
  for (const dir of ["stories", "decisions"]) rmSync(path.join(out, dir), { recursive: true, force: true });
  for (const [file, text] of printed) {
    mkdirSync(path.dirname(path.join(out, file)), { recursive: true });
    writeFileSync(path.join(out, file), text);
  }
}
