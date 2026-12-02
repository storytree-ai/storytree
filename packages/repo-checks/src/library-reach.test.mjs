import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { test } from "node:test";

import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { forgetProjectActivity } from "@storytree/session-management";
import { removeTemp } from "@storytree/test-waits";

import { withLibrary } from "./library-reach.mjs";

test("4.4 · a plan-reading check run against a library holding no storytree project says so, naming the restore command, and reads nothing; one holding it is read", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const home = mkdtempSync(path.join(tmpdir(), "library-reach-"));
  t.after(() => removeTemp(home));
  const address = new URL(url);
  const password = decodeURIComponent(address.password);
  address.password = "";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href } }));
  for (const [name, value] of [["STORYTREE_HOME", home], ["PGPASSWORD", password]]) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
  const said = [];
  t.mock.method(console, "error", (line) => said.push(line));

  const project = `t-${randomBytes(4).toString("hex")}`;
  let read = false;
  const result = await withLibrary(async () => (read = true), "pnpm check", project);
  assert.equal(result, undefined);
  assert.equal(read, false, "an empty library is not read as an empty plan");
  assert.match(said.join("\n"), new RegExp(`no project "${project}".*pnpm library:restore`));

  const owner = await connect({ url });
  t.after(() => dropTestDatabases([`storytree_${project}`]));
  await (await owner.openProject(project)).close();
  await owner.close();
  assert.equal(await withLibrary(async (library) => typeof library.projectTree, "pnpm check", project), "function", "the named library is read");
});

test("4.46 · a plan-reading check run from a home naming an experiment arm, given no project, says the arm's project x-<experiment>-<arm> is missing and then reads it, not storytree", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const home = mkdtempSync(path.join(tmpdir(), "library-reach-"));
  t.after(() => removeTemp(home));
  const address = new URL(url);
  const password = decodeURIComponent(address.password);
  address.password = "";
  const experiment = `t-${randomBytes(4).toString("hex")}`;
  const arm = "map-off";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href }, experiment: { name: experiment, arm } }));
  for (const [name, value] of [["STORYTREE_HOME", home], ["PGPASSWORD", password]]) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }
  const said = [];
  t.mock.method(console, "error", (line) => said.push(line));
  const project = `x-${experiment}-${arm}`;

  let read = false;
  assert.equal(await withLibrary(async () => (read = true), "pnpm check"), undefined);
  assert.equal(read, false);
  assert.equal(said.join("\n"), `The app's library has no project "${project}". Restore it from a snapshot with \`pnpm library:restore\`.`);

  const owner = await connect({ url });
  t.after(() => dropTestDatabases([`storytree_${project}`]));
  await (await owner.openProject(project)).close();
  await owner.close();
  assert.equal(await withLibrary(async (library) => library.name, "pnpm check"), project);
});

test("4.47 · a check withLibrary runs opens the library's activity log by asking for it, gets the same log on every ask, reads back a line it appends, and finds it closed once the check ends", async (t) => {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const home = mkdtempSync(path.join(tmpdir(), "library-reach-"));
  t.after(() => removeTemp(home));
  const address = new URL(url);
  const password = decodeURIComponent(address.password);
  address.password = "";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href } }));
  for (const [name, value] of [["STORYTREE_HOME", home], ["PGPASSWORD", password]]) {
    const before = process.env[name];
    process.env[name] = value;
    t.after(() => (before === undefined ? delete process.env[name] : (process.env[name] = before)));
  }

  const project = `t-${randomBytes(4).toString("hex")}`;
  const owner = await connect({ url });
  t.after(async () => {
    await forgetProjectActivity(owner, project);
    await dropTestDatabases([`storytree_${project}`]);
    await owner.close();
  });
  await (await owner.openProject(project)).close();

  const increment = "increment_0123456789ab";
  const filter = { kinds: ["claimed"], where: { increment } };
  let log;
  let closes;
  let closedBeforeReadEnded;
  const sessions = await withLibrary(async (library, { activityLog }) => {
    assert.equal(typeof library.projectTree, "function");
    log = await activityLog();
    closes = t.mock.method(log, "close");
    assert.equal(await activityLog(), log, "asking again returns the log already opened");
    await log.append(project, { folder: home, session: "earlier", harness: "claude-code", source: "tool", kind: "claimed", increment, reason: "driving it" });
    const lines = (await log.lines(project, filter)).map(({ session }) => session);
    closedBeforeReadEnded = closes.mock.callCount();
    return lines;
  }, "pnpm check", project);
  assert.deepEqual(sessions, ["earlier"]);
  assert.equal(closedBeforeReadEnded, 0, "the log stays open while the check reads");
  assert.equal(closes.mock.callCount(), 1, "the log's own close runs once when the check ends");
  await assert.rejects(log.lines(project, filter), "the log is closed when the check ends");
});
