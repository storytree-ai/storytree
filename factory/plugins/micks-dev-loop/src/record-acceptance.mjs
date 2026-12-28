import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { mintAcceptance, readObservations, recordAcceptance, ACCEPTED_BY } from "./acceptance-health.mjs";
import { reach } from "./reach.mjs";

const PROJECT = "storytree";
const COMMAND = "pnpm record:acceptance";

let server;

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.once("SIGINT", () => {
    console.error("\nrecord: interrupted; stopping Postgres");
    void (server?.stop() ?? Promise.resolve()).finally(() => process.exit(130));
  });
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`\nrecord: ${error.stack ?? error.message}`);
      process.exitCode = 1;
    },
  );
}

async function main(args) {
  const dryRun = args.includes("--dry-run");
  const file = args.find((arg) => !arg.startsWith("--"));
  if (file === undefined) {
    console.error(`usage: ${COMMAND} <observations.json> [--dry-run]`);
    return 2;
  }
  const run = readObservations(readFileSync(file, "utf8"));

  const root = process.cwd();
  const { connect } = await reach(root, "@storytree/library");
  const { readLibrary, storytreeHome } = await reach(root, "@storytree/project-and-caller", ["@storytree/repo-checks/library-server"]);
  const { appLibraryServer } = await reach(root, "@storytree/repo-checks/library-server");
  const { recordingTarget } = await reach(root, "@storytree/repo-checks/test-run");
  const target = recordingTarget({ env: {}, setting: readLibrary(storytreeHome()) });
  let where;
  if (target.library === "app") {
    server = await appLibraryServer(COMMAND, { writes: !dryRun });
    where = { url: server.url };
  } else where = target.library;

  let storytree;
  try {
    storytree = await connect(where);
    const library = await storytree.openProject(PROJECT);
    try {
      return await acceptRun(library, run, { dryRun });
    } finally {
      await library.close();
    }
  } finally {
    await storytree?.close();
    await server?.stop();
  }
}

export async function acceptRun(library, run, { dryRun, log = (line) => console.log(line), error = (line) => console.error(line) }) {
  const { contractsOf } = await reach(process.cwd(), "@storytree/repo-checks/test-run");
  const { stories } = await library.projectTree();
  const story = stories.find(({ id }) => id === run.story) ?? stories.find(({ title }) => title === run.story);
  if (story === undefined) {
    error(`\nThe library's project has no story "${run.story}"; name one by its id in the observations file:`);
    for (const { id, title } of stories) error(`  ${id}  ${title}`);
    return 1;
  }
  const { numbers, contractIds } = contractsOf(story);
  const verdicts = mintAcceptance({ contracts: numbers, checks: run.checks });
  const unknown = [...new Set(run.checks.map(({ contract }) => contract).filter((number) => !contractIds.has(number)))];
  if (unknown.length > 0) log(`checks for contracts "${story.title}" does not have count for none: ${unknown.join(", ")}`);

  log(`\nacceptance of "${story.title}" at commit ${run.commit}, evidence ${run.evidence}, by "${ACCEPTED_BY}":`);
  for (const verdict of verdicts.values()) {
    if (verdict.total === 0) continue;
    log(`  ${verdict.number.padEnd(5)} ${verdict.state.padEnd(12)} ${verdict.note ?? verdict.reason}`);
  }
  if (dryRun) {
    log("\n--dry-run: nothing written.");
    return 0;
  }
  const written = await recordAcceptance(library, contractIds, verdicts, run);
  log(`\nrecorded: ${written.passing} passing, ${written.failing} failing; nothing written for the ${written.notChecked} not checked.`);
  return 0;
}
