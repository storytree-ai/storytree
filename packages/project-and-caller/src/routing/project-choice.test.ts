import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { withTempDir } from "../testing/folders.js";
import { projectOnShow, readProjectChoice, recordProjectChoice } from "./project-choice.js";

test("1.23 · the project on show is the last one recorded in the project-choice file while it is still among the projects, else the first of them; a missing or damaged file reads as no choice", async () => {
  await withTempDir((home) => {
    const file = path.join(home, "project-choice.json");
    const projects = ["notes", "shop", "site"];
    assert.equal(readProjectChoice(file), undefined, "a missing file is no choice");
    assert.equal(projectOnShow(projects, readProjectChoice(file)), "notes", "with no choice, the first");

    recordProjectChoice(file, "shop");
    recordProjectChoice(file, "site");
    assert.equal(readProjectChoice(file), "site", "the last one recorded");
    assert.equal(projectOnShow(projects, readProjectChoice(file)), "site");
    assert.equal(projectOnShow(["notes", "shop"], readProjectChoice(file)), "notes", "a choice no longer among the projects gives the first");

    for (const damaged of ["", '{ "current": "si', "null", '"site"', '{ "current": 7 }']) {
      writeFileSync(file, damaged);
      assert.equal(readProjectChoice(file), undefined, `a damaged file is no choice: ${JSON.stringify(damaged)}`);
    }
  });
});
