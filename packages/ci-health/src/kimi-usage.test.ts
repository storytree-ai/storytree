import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

import { kimiUsage as planKimiUsage } from "@storytree/plan-usage";

import { kimiUsage } from "./ci-times/kimi-usage.js";

test("6.12 · ci-health's manifest declares the kimi-usage service every 15 minutes and its statically imported export is plan-usage's kimiUsage", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8")) as {
    exports: Record<string, string>;
    storytree: { services?: { name: string; from: string; export: string; run: unknown }[] };
  };
  assert.deepEqual((manifest.storytree.services ?? []).filter(({ name }) => name === "kimi-usage"), [
    { name: "kimi-usage", from: "./kimi-usage", export: "kimiUsage", run: { every: "15m" } },
  ]);
  assert.equal(manifest.exports["./kimi-usage"], "./src/ci-times/kimi-usage.ts");
  assert.equal(kimiUsage, planKimiUsage);
});
