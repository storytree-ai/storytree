import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { connect } from "@storytree/library";
import { dropTestDatabases } from "@storytree/local-postgres/testing";
import { claim, forgetProjectActivity, openActivityLog, release } from "@storytree/session-management";
import { removeTemp } from "@storytree/test-waits";
import { workRecords } from "@storytree/work-records";

export function setEnv(t, values) {
  const before = Object.keys(values).map((name) => [name, process.env[name]]);
  for (const [name, value] of Object.entries(values)) process.env[name] = value;
  t.after(() => {
    for (const [name, value] of before) value === undefined ? delete process.env[name] : (process.env[name] = value);
  });
}

export function libraryHome(t) {
  const url = process.env.STORYTREE_TEST_PG_URL;
  assert.ok(url, "STORYTREE_TEST_PG_URL is not set: run these tests through `pnpm test`, which starts a local Postgres");
  const home = mkdtempSync(path.join(tmpdir(), "capability-list-home-"));
  t.after(() => removeTemp(home));
  const address = new URL(url);
  const password = decodeURIComponent(address.password);
  address.password = "";
  const experiment = `t-${randomBytes(4).toString("hex")}`;
  const arm = "claims";
  writeFileSync(path.join(home, "settings.json"), JSON.stringify({ library: { location: "postgres", address: address.href }, experiment: { name: experiment, arm } }));
  setEnv(t, { STORYTREE_HOME: home, PGPASSWORD: password });
  return { url, project: `x-${experiment}-${arm}` };
}

export async function plannedLibrary(t) {
  const { url, project } = libraryHome(t);
  const opened = [];
  t.after(async () => {
    for (const close of opened.reverse()) await close();
  });
  const owner = await connect({ url });
  opened.push(async () => {
    await forgetProjectActivity(owner, project);
    await dropTestDatabases([`storytree_${project}`]);
    await owner.close();
  });
  const library = await owner.openProject(project);
  opened.push(() => library.close());
  const log = await openActivityLog(owner);
  opened.push(() => log.close());

  const story = await library.addStory({ title: "The till", description: "Taking payment." });
  const drawer = await library.addCapability({ title: "1 · The drawer", story: story.id });
  const receipts = await library.addCapability({ title: "2 · Receipts", story: story.id });
  const contract = await library.addContract({ title: "1.1 · The drawer opens", capability: drawer.id });
  const arc = await workRecords(library).createArc({ title: "Cash", intent: "Hold cash.", endState: "It is held." });

  let numbered = 2;
  const increment = async (title, listed) => {
    const capabilities = listed ?? [(await library.addCapability({ title: `${++numbered} · ${title}`, story: story.id })).id];
    const added = await workRecords(library).addIncrement({ arc: arc.id, title, objective: title, body: title, capabilities });
    await workRecords(library).advanceIncrement(added.id, "active");
    return added.id;
  };
  const context = (branch, session) => ({ log, library, project, session, harness: "claude-code", ...(branch === undefined ? {} : { branch }) });
  const claimOn = async (id, branch, session = "another-session") => {
    const answer = await claim(context(branch, session), id, "driving it");
    assert.equal(answer.ok, true, JSON.stringify(answer));
    assert.equal(answer.claim.branch, branch, "the claim stands on the branch");
  };
  const letGo = async (id, session = "another-session") => {
    const answer = await release(context(undefined, session), id);
    assert.equal(answer.ok, true, JSON.stringify(answer));
  };
  return { project, library, drawer, receipts, contract, increment, claimOn, letGo };
}
