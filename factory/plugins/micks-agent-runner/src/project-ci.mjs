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
    const open = async (project) => {
      if (!storytree) {
        const where = locateLibrary();
        if (!where.found) throw new Error(`the library is not reachable: ${where.message}`);
        storytree = await connect(where.connect);
      }
      return storytree.openProject(project);
    };
    const projects = config.projects.filter(({ checkout }) => checkout).map(({ name, checkout }) => ({ name, folder: checkout }));
    try {
      await readProjectsCi({ projects, open, state: join(config.lanesDir, "project-ci.json"), log: host.log });
    } finally {
      await storytree?.close();
    }
  },
};
