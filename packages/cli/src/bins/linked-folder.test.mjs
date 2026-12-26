import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { removeTemp } from "@storytree/test-waits";

const PACKAGE = fileURLToPath(new URL("../../", import.meta.url));
const TSX = import.meta.resolve("tsx");

const temp = realpathSync.native(mkdtempSync(path.join(tmpdir(), "linked-command-")));
const links = [];
after(async () => {
  for (const each of links.splice(0)) unlinkSync(each);
  await removeTemp(temp);
});

function link(target, at) {
  symlinkSync(target, at, "junction");
  links.push(at);
  return at;
}

const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:STORYTREE_|NODE_TEST_CONTEXT$)/i.test(name)));

function start(program, { cwd, imports = [] }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...imports, program], { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 90_000 });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
}

test("16.4 · bins/build.ts started through a linked folder builds a command that runs into its package's dist and says so, as by its real path", async () => {
  const checkout = path.join(temp, "checkout");
  const own = path.join(checkout, "packages", "cli");
  const bins = path.join(own, "src", "bins");
  mkdirSync(bins, { recursive: true });
  copyFileSync(path.join(PACKAGE, "src", "bins", "build.ts"), path.join(bins, "build.ts"));
  writeFileSync(path.join(own, "package.json"), JSON.stringify({ type: "module" }));
  writeFileSync(path.join(bins, "storytree.ts"), `const planted: string = "planted command";\nconsole.log(planted);\n`);
  link(path.join(PACKAGE, "node_modules"), path.join(own, "node_modules"));
  const linked = link(checkout, path.join(temp, "linked"));
  const dist = path.join(own, "dist");
  const build = async (folder) => {
    await removeTemp(dist);
    const said = await start(path.join(folder, "packages", "cli", "src", "bins", "build.ts"), { cwd: checkout, imports: ["--import", TSX] });
    assert.equal(said.status, 0, said.stdout + said.stderr);
    return { said, ran: await start(path.join(dist, "storytree.mjs"), { cwd: checkout }) };
  };

  const real = await build(checkout);
  assert.deepEqual(real, {
    said: { status: 0, stdout: `built ${path.join("packages", "cli", "dist", "storytree.mjs")}\n`, stderr: "" },
    ran: { status: 0, stdout: "planted command\n", stderr: "" },
  });
  assert.deepEqual(await build(linked), real);
});
