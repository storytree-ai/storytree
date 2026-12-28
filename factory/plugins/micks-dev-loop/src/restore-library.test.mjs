import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { reach } from "./reach.mjs";
import { removeTemp, storytree } from "./testing.mjs";

const { connect } = await reach(storytree, "@storytree/library");
const { dropTestDatabases } = await reach(storytree, "@storytree/local-postgres/testing");
const script = fileURLToPath(new URL("restore-library.mjs", import.meta.url));

async function restore(args, { settings, env = {} } = {}) {
  const home = mkdtempSync(path.join(tmpdir(), "restore-args-"));
  try {
    if (settings !== undefined) writeFileSync(path.join(home, "settings.json"), JSON.stringify(settings));
    const run = spawnSync(process.execPath, ["--import", "tsx", script, ...args], {
      cwd: storytree,
      encoding: "utf8",
      env: { ...process.env, STORYTREE_HOME: home, ...env },
    });
    return { status: run.status, stdout: run.stdout, stderr: run.stderr };
  } finally {
    await removeTemp(home);
  }
}

test("5.3 a snapshot path alone is read as the snapshot, not answered with the usage line", async () => {
  const missing = path.join(tmpdir(), "no-such-snapshot-4f1c.json");
  const run = await restore([missing]);
  assert.equal(run.status, 1);
  assert.doesNotMatch(run.stderr, /usage:/);
  assert.match(run.stderr, /no-such-snapshot-4f1c\.json/);
});

test("5.3 a snapshot path before or after --project is read as the snapshot", async () => {
  const missing = path.join(tmpdir(), "no-such-snapshot-4f1c.json");
  for (const args of [[missing, "--project", "p"], ["--project", "p", missing]]) {
    const run = await restore(args);
    assert.doesNotMatch(run.stderr, /usage:/, args.join(" "));
    assert.match(run.stderr, /no-such-snapshot-4f1c\.json/, args.join(" "));
  }
});

test("5.3 no snapshot path is answered with the usage line", async () => {
  assert.match((await restore([])).stderr, /usage:/);
  assert.match((await restore(["--project", "p"])).stderr, /usage:/);
});

test("5.3 the script loaded with no snapshot path says the usage line, exits 1 and opens nothing", async (t) => {
  const said = t.mock.method(console, "error", () => {});
  const before = { argv: process.argv, exitCode: process.exitCode, interrupts: process.listeners("SIGINT") };
  t.after(() => {
    process.argv = before.argv;
    process.exitCode = before.exitCode;
    for (const listener of process.listeners("SIGINT")) if (!before.interrupts.includes(listener)) process.removeListener("SIGINT", listener);
  });
  process.argv = [process.execPath, script];
  await import("./restore-library.mjs");
  await new Promise((done) => setImmediate(done));
  assert.deepEqual(said.mock.calls.map((call) => call.arguments), [["usage: pnpm library:restore <snapshot.json> [--project <name>]"]]);
  assert.equal(process.exitCode, 1);
});

test("5.10 a snapshot is restored into the library the setting names by its address, which the run names", { timeout: 60_000 }, async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run the tests via `pnpm test`");
  const [from, into] = [`t-${randomBytes(4).toString("hex")}`, `t-${randomBytes(4).toString("hex")}`];
  t.after(() => dropTestDatabases([`storytree_${from}`, `storytree_${into}`]));
  const storytree = await connect({ url });
  let snapshot;
  try {
    const library = await storytree.openProject(from);
    try {
      await library.addStory({ title: "The kettle", description: "The kettle boils water." });
    } finally {
      await library.close();
    }
    snapshot = await storytree.snapshot(from);
  } finally {
    await storytree.close();
  }
  const dir = mkdtempSync(path.join(tmpdir(), "restore-snapshot-"));
  t.after(() => removeTemp(dir));
  const file = path.join(dir, "snapshot.json");
  writeFileSync(file, JSON.stringify(snapshot));

  const address = new URL(url);
  const password = decodeURIComponent(address.password);
  address.password = "";
  const run = await restore([file, "--project", into], { settings: { library: { location: "postgres", address: address.href } }, env: { PGPASSWORD: password } });
  assert.equal(run.status, 0, run.stderr);
  assert.ok(run.stdout.includes(`the library at ${address.href}`), run.stdout);

  const after = await connect({ url });
  try {
    assert.ok((await after.listProjects()).includes(into), "the project is in the library the setting names");
    const restored = await after.openProject(into);
    try {
      assert.deepEqual((await restored.projectTree()).stories.map((story) => story.title), ["The kettle"]);
    } finally {
      await restored.close();
    }
  } finally {
    await after.close();
  }
});

test("5.12 storytree's command line mounts this plugin's library tools, each running its script with the words given, and a run that fails is refused with what it said", async () => {
  const { standIn } = await reach(storytree, "@storytree/plugin-loader", ["@storytree/base-dev-loop"]);
  const factory = fileURLToPath(new URL("../../..", import.meta.url));
  const composition = standIn({ parts: [], owners: [], graph: {} }, "verbs", { folder: factory, plugins: { "micks-dev-loop": "micks-dev-loop" } });
  assert.deepEqual(composition.failed, {});
  const family = composition.parts.flat().find(({ name }) => name === "library-tools");
  assert.deepEqual(family.verbs.map(({ command }) => command.name), ["export", "restore", "record-acceptance", "fold"]);
  const verb = (name) => family.verbs.find(({ command }) => command.name === name);
  const missing = path.join(tmpdir(), "no-such-snapshot-4f1c.json");
  await assert.rejects(verb("restore").act({ snapshot: missing, project: "p" }, { folder: storytree }), /no-such-snapshot-4f1c\.json/);
  await assert.rejects(verb("restore").act({}, { folder: storytree }), /usage: pnpm library:restore/);
  await assert.rejects(verb("record-acceptance").act({ "dry-run": true }, { folder: storytree }), /usage: pnpm record:acceptance/);
});
