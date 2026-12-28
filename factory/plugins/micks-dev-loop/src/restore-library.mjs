import { readFileSync } from "node:fs";

import { reach } from "./reach.mjs";

const COMMAND = "pnpm library:restore";

let server;
process.once("SIGINT", () => {
  console.error("\nrestore: interrupted; stopping Postgres");
  void (server?.stop() ?? Promise.resolve()).finally(() => process.exit(130));
});

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    console.error(`\nrestore: ${error.stack ?? error.message}`);
    process.exitCode = 1;
  },
);

async function main() {
  const args = process.argv.slice(2);
  const at = args.indexOf("--project");
  const project = at === -1 ? undefined : args[at + 1];
  const file = args.find((arg, index) => !arg.startsWith("--") && (at === -1 || index !== at + 1));
  if (file === undefined || (at !== -1 && project === undefined)) {
    console.error(`usage: ${COMMAND} <snapshot.json> [--project <name>]`);
    return 1;
  }
  const snapshot = JSON.parse(readFileSync(file, "utf8"));
  const root = process.cwd();
  const { connect, RestoreRefusedError } = await reach(root, "@storytree/library");
  const { readLibrary, storytreeHome } = await reach(root, "@storytree/project-and-caller", ["@storytree/repo-checks/library-server"]);
  const { settingLibraryServer } = await reach(root, "@storytree/repo-checks/library-server");
  const name = project ?? snapshot.project;
  console.log(`restoring the snapshot of "${snapshot.project}" taken ${snapshot.takenAt} into "${name}"`);
  server = await settingLibraryServer(COMMAND, { setting: readLibrary(storytreeHome()), writes: true });
  let storytree;
  try {
    storytree = await connect(server.where);
    await storytree.restore(name, snapshot);
  } catch (error) {
    if (!(error instanceof RestoreRefusedError)) throw error;
    console.error(`\n${error.message}\nRestore it under a new name with --project <name>.`);
    return 1;
  } finally {
    await storytree?.close();
    await server.stop();
  }
  console.log(`restored: ${snapshot.records.length} records and ${snapshot.history.length} history entries into "${name}"`);
  return 0;
}
