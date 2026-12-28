import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { removeTemp } from "@storytree/test-waits";

const NODE_24_24_0_LICENSE_SHA256 = "0d3371e921ea91519c5fb046f169eb2fb3ac3a9cee53d06a7e87604425dc491b";

test("4.57 · the pinned Node version's own licence is staged as NODE-LICENSE with nothing fetched", async (t) => {
  // @ts-expect-error: a plain .mjs packaging script, outside the typed source
  const { stageNodeLicense } = await import("../tools.mjs");
  assert.equal(typeof stageNodeLicense, "function", "tools.mjs exports no stageNodeLicense: the licence is still downloaded");
  const fetched = t.mock.method(globalThis, "fetch", async () => { throw new Error("no network in this test"); });
  const dir = mkdtempSync(path.join(tmpdir(), "storytree node licence "));
  try {
    await stageNodeLicense(dir);
    assert.equal(createHash("sha256").update(readFileSync(path.join(dir, "NODE-LICENSE"))).digest("hex"), NODE_24_24_0_LICENSE_SHA256);
    assert.equal(fetched.mock.callCount(), 0);
  } finally { await removeTemp(dir); }
});
