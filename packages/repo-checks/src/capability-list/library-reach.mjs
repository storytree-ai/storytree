import path from "node:path";

import { locateLibrary, readExperiment, readLibrary } from "@storytree/project-and-caller";
import { connect, useStoryKinds } from "@storytree/library";
import { pinKinds } from "@storytree/map/kinds";
import { DataDirInUseError, start } from "@storytree/local-postgres";
import { openActivityLog } from "@storytree/session-management";

import { appHome } from "../../../../apps/desktop/src/home.ts";

useStoryKinds(pinKinds);

const PROJECT = "storytree";

let server;

const activityLogs = new WeakMap();

export function activityLogOf(library) {
  return activityLogs.get(library)?.();
}

export async function stopStartedLibrary() {
  await server?.stop();
}

export async function withLibrary(read, command, project) {
  const home = path.dirname(appHome().pgdata);
  if (project === undefined) {
    const arm = readExperiment(home);
    project = arm === undefined ? PROJECT : `x-${arm.name}-${arm.arm}`;
  }
  const where = locateLibrary({ home, dataDir: appHome().pgdata });
  let options = where.found ? where.connect : undefined;
  if (options === undefined && readLibrary(home).location === "local") {
    try {
      server = await start({ dataDir: appHome().pgdata, owner: command });
    } catch (error) {
      if (!(error instanceof DataDirInUseError)) throw error;
      console.error(`The app's library in ${appHome().pgdata} is in use by process ${error.pid}. When it has finished, run \`${command}\` again.`);
      return undefined;
    }
    options = { url: server.url };
  }
  const storytree = await connect(options);
  try {
    if (!(await storytree.listProjects()).includes(project)) {
      console.error(`The app's library has no project "${project}". Restore it from a snapshot with \`pnpm library:restore\`.`);
      return undefined;
    }
    const library = await storytree.openProject(project);
    let opened;
    const activityLog = () => (opened ??= openActivityLog(storytree));
    activityLogs.set(library, activityLog);
    try {
      return await read(library, { activityLog, ownDatabase: (name) => storytree.ownDatabase(name) });
    } finally {
      try {
        await (await opened?.catch(() => undefined))?.close();
      } finally {
        await library.close();
      }
    }
  } finally {
    await storytree.close();
    await server?.stop();
  }
}
