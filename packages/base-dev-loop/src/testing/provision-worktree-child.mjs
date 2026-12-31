import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";

import { provision } from "../provision-worktree.mjs";
import { linkingInstall } from "./provision-worktree-fixtures.mjs";

const [root, report, name] = process.argv.slice(2);
const at = (file) => path.join(report, file);

function install(where) {
  appendFileSync(at("installs"), `${name} ${process.pid}\n`);
  const until = Date.now() + 60_000;
  while (!existsSync(at("go"))) {
    if (Date.now() > until) return { ok: false, code: 3 };
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
  }
  return readFileSync(at("go"), "utf8") === name ? { ok: false, code: 1 } : linkingInstall([])(where);
}

const result = provision({ root, install, log: (line) => appendFileSync(at(`${name}.log`), `${line}\n`), lock: { waitMs: 60_000, pollMs: 10 } });
writeFileSync(at(`${name}.result`), JSON.stringify(result));
