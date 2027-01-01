import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { test } from "node:test";

import type { VerbRefusal } from "@storytree/library/verbs";
import { removeTemp } from "@storytree/test-waits";

import { voiceDoorIn } from "../testing/hear-factory.js";
import { hear } from "../testing/hear-verb.js";
import { answersVersion, cleanups, doorFactory, emptyFactory, fakeTools, filesUnder, newIncrement, nowhere, ON_THE_BOX, POSTGRES_TOOLS, refusal, ROOT, scratch, shims, withEnv } from "../testing/hear-world.js";

test("15.102 · `quality hear` refuses when the databases it would copy cannot be read, saying so, and saves nothing", ON_THE_BOX, async () => {
  const { increment, pictures } = newIncrement();

  const said = await refusal(nowhere(process.env["PATH"]!), { increment, ask: JSON.stringify([{ tool: "catch_up" }]), factory: doorFactory() });

  assert.match(said, /databases[^\n]*could not be read/i);
  assert.match(said, /could not be read: psql: error: /, "with what psql said of it");
  assert.deepEqual(filesUnder(pictures), []);

  const silent = shims({ psql: `${answersVersion("psql")}\nexit 1` });
  const unsaid = await refusal(nowhere(`${silent}${delimiter}${process.env["PATH"]}`), { increment, ask: JSON.stringify([{ tool: "catch_up" }]), factory: doorFactory() });
  assert.match(unsaid, /could not be read: Command failed: [^\n]*psql/, "a psql that says nothing is still named");
  assert.deepEqual(filesUnder(pictures), []);
});

test("15.104 · `quality hear` refuses a step file that is not JSON, not a list or an empty list, and one with faulty steps naming each of them and no sound one, starting nothing", async () => {
  const tools = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  const factory = doorFactory();
  const { increment, pictures } = newIncrement();
  const ask = (text: string) => refusal(nowhere(tools.path), { increment, ask: text, factory });

  assert.match(await ask("catch_up, then the FYIs"), /JSON/i);
  assert.match(await ask("catch_up, then the FYIs"), /^the steps are not JSON: /);
  assert.match(await ask(JSON.stringify({ tool: "catch_up" })), /list of steps/i);
  assert.match(await ask("[]"), /list of steps/i);
  const said = await ask(JSON.stringify([
    { tool: "catch_up", arguments: { open: true } },
    {},
    { tool: 7 },
    { storytree: "fyi list" },
    { storytree: ["fyi", 3] },
    { storytree: ["fyi", "list"] },
    { tool: "catch_up", arguments: "all" },
    "catch_up",
    { tool: "catch_up", storytree: ["fyi", "list"] },
    { tool: "who" },
    { storytree: [] },
    { tool: "" },
    null,
    { tool: "catch_up", arguments: null },
    { tool: "catch_up", arguments: ["open"] },
  ]));
  for (const step of [2, 3, 4, 5, 7, 8, 9]) assert.match(said, new RegExp(`step ${step}\\b`, "i"), `step ${step} is at fault:\n${said}`);
  for (const step of [11, 12, 13, 14, 15]) assert.match(said, new RegExp(`step ${step}\\b`, "i"), `step ${step} is at fault:\n${said}`);
  for (const step of [1, 6, 10]) assert.doesNotMatch(said, new RegExp(`step ${step}\\b`, "i"), `step ${step} is sound:\n${said}`);
  assert.deepEqual(tools.used(), []);
  assert.ok(!existsSync(pictures));
});

test("15.104 · `quality hear` refuses an increment id that is not an increment's, one going on into a path and one ending in an increment's id alike, naming it, starting nothing and writing nothing where it points", async () => {
  const tools = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  const factory = doorFactory();
  const escaped = `qa-hear-escaped-${randomBytes(6).toString("hex")}`;

  for (const increment of [`increment_0123456789ab/../${escaped}`, `../${escaped}/increment_0123456789ab`]) {
    const pointed = resolve("/tmp", `qa-${increment}-pictures`);
    cleanups.push(() => removeTemp(pointed));
    const said = await refusal(nowhere(tools.path), { increment, ask: JSON.stringify([{ tool: "catch_up" }]), factory });
    assert.ok(said.includes(`${increment} is no increment's id`), said);
    await withEnv(nowhere(tools.path), () => assert.rejects(hear({ increment, ask: JSON.stringify([{ tool: "catch_up" }]), factory }, ROOT), (error: VerbRefusal) => error.misuse === true));
    assert.ok(!existsSync(pointed), pointed);
  }
  assert.deepEqual(tools.used(), []);
});

test("15.104 · `quality hear` refuses a factory folder with no voice door, naming it, whether given as `--factory` or the box's configured one, starting nothing", async () => {
  const tools = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  const ask = JSON.stringify([{ tool: "catch_up" }]);
  const { increment, pictures } = newIncrement();

  const given = emptyFactory();
  const flagged = await refusal(nowhere(tools.path), { increment, ask, factory: given }, checkoutWithDoorFiles());
  assert.ok(flagged.includes(given) && /voice/i.test(flagged), `the folder given is named, over the checkout's own: ${flagged}`);

  const from = checkoutWithDoorFiles();
  const relative = await refusal(nowhere(tools.path), { increment, ask, factory: "hear-no-door" }, from);
  assert.ok(relative.includes(join(from, "hear-no-door")), `a relative folder is read from the caller's folder: ${relative}`);

  const configured = emptyFactory();
  const fallen = await refusal({ ...nowhere(tools.path), STORYTREE_FACTORY: configured }, { increment, ask });
  assert.ok(fallen.includes(configured) && /voice/i.test(fallen), `the box's configured folder is named: ${fallen}`);
  assert.deepEqual(tools.used(), []);
  assert.ok(!existsSync(pictures));
});

function checkoutWithDoorFiles(): string {
  const checkout = scratch("hear-checkout-");
  voiceDoorIn(join(checkout, "factory"));
  return checkout;
}

test("15.104 · `quality hear` on a computer with neither bubblewrap nor Postgres 16's tools on its path refuses, naming both", async () => {
  const { increment, pictures } = newIncrement();
  const said = await refusal(nowhere(scratch("hear-path-")), { increment, ask: JSON.stringify([{ tool: "catch_up" }]), factory: doorFactory() });
  assert.match(said, /bubblewrap|bwrap/i);
  assert.match(said, /Postgres(QL)? 16/i);
  assert.ok(!existsSync(pictures));
});

test("15.104 · `quality hear` names only what is missing: bubblewrap, or Postgres 16's tools where there are none or another version's, starting nothing", { skip: process.platform === "win32" ? "platform:posix: the stand-in tools are shell scripts" : false }, async () => {
  const ask = JSON.stringify([{ tool: "catch_up" }]);
  const factory = doorFactory();
  const said = async (tools: ReturnType<typeof fakeTools>) => {
    const { increment, pictures } = newIncrement();
    const message = await refusal(nowhere(tools.path), { increment, ask, factory });
    assert.deepEqual(tools.used(), []);
    assert.ok(!existsSync(pictures));
    return message;
  };

  const noSandbox = await said(fakeTools(POSTGRES_TOOLS));
  assert.match(noSandbox, /bubblewrap|bwrap/i);
  assert.doesNotMatch(noSandbox, /Postgres(QL)? 16/i);
  for (const tools of [fakeTools(["bwrap"]), fakeTools(["bwrap", ...POSTGRES_TOOLS], 15)]) {
    const noPostgres = await said(tools);
    assert.match(noPostgres, /Postgres(QL)? 16/i);
    assert.doesNotMatch(noPostgres, /bubblewrap|bwrap/i);
  }

  const failing = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  writeFileSync(join(failing.path, "psql"), "#!/bin/sh\nexit 1\n");
  assert.match(await said(failing), /Postgres(QL)? 16/i, "a tool whose version cannot be asked is missing");

  const unrunnable = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  chmodSync(join(unrunnable.path, "bwrap"), 0o644);
  assert.match(await said(unrunnable), /bubblewrap|bwrap/i, "a file that cannot be run is no tool");

  const folder = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  rmSync(join(folder.path, "bwrap"));
  mkdirSync(join(folder.path, "bwrap"));
  assert.match(await said(folder), /bubblewrap|bwrap/i, "a folder of that name is no tool");

  const here = fakeTools(["bwrap", ...POSTGRES_TOOLS]);
  const { increment } = newIncrement();
  const came = process.cwd();
  process.chdir(here.path);
  try {
    const unfound = await refusal(nowhere(""), { increment, ask, factory });
    assert.match(unfound, /bubblewrap|bwrap/i, "a tool lying in the current folder is not on an empty PATH");
    assert.deepEqual(here.used(), []);
  } finally {
    process.chdir(came);
  }
});
