import assert from "node:assert/strict";
import { test } from "node:test";

import { connect } from "../../project/index.js";
import { dropTestDatabases, testServerUrl, uniqueProjectName } from "../../testing/pg.js";
import { functionDescriptionMethods } from "./function-descriptions.js";

test("14.22 · a description written through one library is read through another on the same project, and a second write for a described hash keeps the first", async () => {
  const name = uniqueProjectName();
  const first = await connect({ url: testServerUrl() });
  const second = await connect({ url: testServerUrl() });
  try {
    const writer = functionDescriptionMethods((await first.openProject(name)).pool);
    const reader = functionDescriptionMethods((await second.openProject(name)).pool);
    assert.deepEqual([...(await reader.functionDescriptions([]))], []);
    assert.deepEqual([...(await reader.functionDescriptions(["h1"]))], [], "a hash never written has no description");

    await writer.recordFunctionDescriptions([
      { hash: "h1", description: "sorts the rows by date", model: "haiku-a" },
      { hash: "h2", description: "sends the mail", model: "haiku-a" },
    ]);
    await writer.recordFunctionDescriptions([
      { hash: "h1", description: "something else entirely", model: "haiku-b" },
      { hash: "h3", description: "closes the door", model: "haiku-b" },
    ]);

    const read = await reader.functionDescriptions(["h1", "h2", "h3", "h4"]);
    assert.deepEqual([...read].sort(([a], [b]) => a.localeCompare(b)), [
      ["h1", { hash: "h1", description: "sorts the rows by date", model: "haiku-a" }],
      ["h2", { hash: "h2", description: "sends the mail", model: "haiku-a" }],
      ["h3", { hash: "h3", description: "closes the door", model: "haiku-b" }],
    ]);
  } finally {
    await first.close();
    await second.close();
    await dropTestDatabases([`storytree_${name}`]);
  }
});
