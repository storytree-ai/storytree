import { join } from "node:path";

import { poolConfig } from "./pool-config.mjs";
import { laneEnv } from "./services.mjs";

export const projectCi = {
  async start(host) {
    const { readProjectsCi } = await import("@storytree/ci-health");
    const { connect } = await import("@storytree/library");
    const { locateLibrary } = await import("@storytree/project-and-caller");
    const config = poolConfig();
    Object.assign(process.env, laneEnv(process.env, { config }));
    let storytree;
    try {
      let server;
      let identities;
      try {
        const where = locateLibrary();
        if (!where.found) throw new Error(where.message);
        server = new URL(where.connect.address ?? where.connect.url).host;
        storytree = await connect(where.connect);
        identities = await storytree.projectIdentities();
      } catch (error) {
        host.log(`the library is not reachable, so no project's CI was read: ${error.message}`);
        return;
      }
      const projects = config.projects.filter(({ checkout }) => checkout).flatMap(({ name, checkout }) => {
        if (identities[name] !== undefined) return [{ name, folder: checkout, identity: `${server}/${name}#${identities[name]}` }];
        host.log(`${name}: has no library on this server, so its CI was not read`);
        return [];
      });
      await readProjectsCi({ projects, open: (project) => storytree.openProject(project), state: join(config.lanesDir, "project-ci.json"), log: host.log });
    } finally {
      await storytree?.close();
    }
  },
};
