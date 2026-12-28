import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { spendConfig } from "./config.js";

const CONFIG = { project: "demo-project-1", billingTable: "gcp_billing_export_v1_000000_000000_000000", budget: 73519 };
const FIELDS = ["project", "billingTable", "budget"] as const;
const VALUES = /demo-|000000_000000|73519|86420|97531|64208/;

async function homeWith(t: TestContext, text?: string): Promise<string> {
  const home = await mkdtemp(path.join(tmpdir(), "spend-home-"));
  t.after(() => removeTemp(home));
  if (text !== undefined) {
    await mkdir(path.join(home, ".storytree"));
    await writeFile(path.join(home, ".storytree", "factory.json"), text);
  }
  return home;
}

function refusal(home: string, what: string): string {
  try {
    spendConfig(home);
  } catch (error) {
    return (error as Error).message;
  }
  return assert.fail(`${what}: the config was accepted`);
}

test("3.17 · the config is the gcpSpend object of .storytree/factory.json in the home given, which is the user's home by default", async (t) => {
  const home = await homeWith(t, JSON.stringify({ another: { project: "not-this-one" }, gcpSpend: CONFIG }));
  assert.deepEqual(spendConfig(home), CONFIG);
  const second = { project: "other-project-2", billingTable: "gcp_billing_export_v1_111111_111111_111111", budget: 12.5 };
  assert.deepEqual(spendConfig(await homeWith(t, JSON.stringify({ gcpSpend: second }))), second);

  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  Object.assign(process.env, { HOME: home, USERPROFILE: home });
  assert.deepEqual(spendConfig(), CONFIG);
});

test("3.18 · a missing config file is refused naming factory.json, and one that is not JSON is refused saying so, echoing none of its text", async (t) => {
  assert.match(refusal(await homeWith(t), "no file"), /factory\.json/);
  for (const text of ["", "demo-project-1", '{"gcpSpend":{"project":demo-project-1}}', `{"gcpSpend":${JSON.stringify(CONFIG)}`]) {
    const what = JSON.stringify(text);
    const message = refusal(await homeWith(t, text), what);
    assert.match(message, /factory\.json is not JSON/, what);
    assert.doesNotMatch(message, VALUES, what);
  }
});

test("3.19 · a config with no gcpSpend object, or a missing or wrong-typed field, is refused naming factory.json and the field at fault, never a value", async (t) => {
  for (const file of [null, {}, { gcpSpend: null }, { gcpSpend: "demo-project-1" }]) {
    const what = JSON.stringify(file);
    const message = refusal(await homeWith(t, what), what);
    assert.match(message, /factory\.json/, what);
    assert.doesNotMatch(message, VALUES, what);
  }

  const wrong = { project: [undefined, null, 86420], billingTable: [undefined, null, 97531], budget: [undefined, null, "64208"] };
  for (const field of FIELDS) {
    for (const value of wrong[field]) {
      const what = JSON.stringify({ gcpSpend: { ...CONFIG, [field]: value } });
      const message = refusal(await homeWith(t, what), what);
      assert.match(message, /factory\.json/, what);
      for (const other of FIELDS) assert.equal(new RegExp(`\\b${other}\\b`).test(message), other === field, `${what}: ${message}`);
      assert.doesNotMatch(message, VALUES, what);
    }
  }
});
