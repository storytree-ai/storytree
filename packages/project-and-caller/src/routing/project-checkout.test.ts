import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { connect } from "@storytree/library";

import { git, withTempDir, writeMarker } from "../testing/folders.js";
import { dropTestProjects, markedProject, testServerUrl, uniqueProjectName } from "../testing/pg.js";
import * as routing from "./index.js";
import { machineOf, registerTrunk } from "./trunks.js";

test("1.26 the folder to look for a project's files in is the session's own when it belongs to the project, else the project's approved checkout registered for this computer, else the session's own", async () => {
  const [project, unapproved, unregistered, other] = [uniqueProjectName(), uniqueProjectName(), uniqueProjectName(), uniqueProjectName()];
  await withTempDir(async (dir) => {
    const home = path.join(dir, "home");
    const elsewhere = path.join(dir, "another-computer");
    const folder = (...parts: string[]) => {
      const made = path.join(dir, ...parts);
      mkdirSync(made, { recursive: true });
      return made;
    };
    const marked = (name: string, named: string) => {
      const made = folder(name);
      git(made, "init", "-q");
      writeMarker(made, `${JSON.stringify({ project: named })}\n`);
      return made;
    };
    const registered = folder("registered");
    marked("clone", project);
    const clone = folder("clone", "src", "deep");
    const others = marked("other", other);
    const plain = folder("plain");
    const storytree = await connect({ url: testServerUrl() });
    try {
      await markedProject(storytree, registered, project, home);
      const machine = machineOf(home);
      await registerTrunk(storytree, { project: unapproved, machine: machine.id, machineName: machine.name, folder: folder("unapproved") });

      const at = (named: string, from: string, on: string = home) => routing.projectCheckout(storytree, named, from, on);
      assert.equal(await at(project, clone), clone, "a session belonging to the project keeps its own folder, not the registered checkout");
      assert.equal(await at(project, others), registered, "a session of another project is given the registered checkout");
      assert.equal(await at(project, plain), registered, "a session in no project is given the registered checkout");
      assert.equal(await at(project, others, elsewhere), others, "a checkout registered for another computer is not this one's");
      assert.equal(await at(unapproved, others), others, "a checkout nobody approved is not used");
      assert.equal(await at(unregistered, others), others, "with no checkout registered, the session's own");
    } finally {
      try {
        await storytree.close();
      } finally {
        await dropTestProjects([project]);
      }
    }
  });
});
