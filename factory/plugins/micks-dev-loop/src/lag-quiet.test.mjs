import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

import { removeTemp } from "./testing.mjs";

const subject = new URL("./lag-quiet.mjs", import.meta.url).href;

test("8.62 the lag window's folder (lag-box) is in the lanes folder the pool configuration names, ~/storytree-lanes on a machine with no pool configuration", (t) => {
  for (const configured of [true, false]) {
    const home = mkdtempSync(path.join(tmpdir(), "lag-quiet-"));
    t.after(() => removeTemp(home));
    if (configured) {
      mkdirSync(path.join(home, ".storytree"));
      writeFileSync(path.join(home, ".storytree", "agent-pool.json"), JSON.stringify({ lanes: "~/pool-elsewhere" }));
    }
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.AGENT_POOL_CONFIG;
    delete env.LANES_DIR;
    const read = spawnSync(process.execPath, ["--input-type=module", "-e", `const { BOX } = await import(${JSON.stringify(subject)}); console.log(BOX);`], { env, encoding: "utf8" });
    assert.equal(read.status, 0, read.stderr);
    assert.equal(read.stdout, `${path.join(home, configured ? "pool-elsewhere" : "storytree-lanes", "lag-box")}\n`);
  }
});
