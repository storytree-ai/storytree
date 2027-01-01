import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { studyRole as makeStudyRole } from "../../../../../packages/library-host/src/study-role.mjs";

export async function main({ home = homedir(), studyRole = makeStudyRole } = {}) {
  const password = (await readFile(join(home, ".storytree", "library-host", "postgres-password"), "utf8")).trim();
  await studyRole({
    url: `postgres://storytree_agents:${encodeURIComponent(password)}@127.0.0.1:5432/postgres`,
    role: "storytree_agents_study",
    service: "storytree-study",
    serviceFile: join(home, ".pg_service.conf")
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
