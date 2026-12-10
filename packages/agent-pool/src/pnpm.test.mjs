import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { prepareCheckout } from "./launch.mjs";
import { storytreeCommand } from "./runner.mjs";
import { boxDefaults } from "./watch.mjs";

const args = ["install", "--frozen-lockfile", "--silent"];
const execPath = "/home/box/.nvm/versions/node/v24.24.0/bin/node";
const corepack = "/home/box/.nvm/versions/node/v24.24.0/bin/corepack";
const through = (rest) => [corepack, ["pnpm", ...rest]];

test("3.57 · pnpm runs from PATH when one of PATH's folders holds a pnpm, and otherwise as `corepack pnpm` through the corepack beside the running node", async () => {
  const { pnpmCommand } = await import("./pnpm.mjs");
  const exists = (file) => file === "/usr/local/bin/pnpm" || file === corepack;
  for (const platform of ["linux", "darwin"]) {
    assert.deepEqual(pnpmCommand(args, { platform, path: "/usr/bin:/usr/local/bin:/opt/x", execPath, exists }), ["pnpm", args], `${platform}: on PATH`);
    assert.deepEqual(pnpmCommand(args, { platform, path: "/usr/bin:/opt/x", execPath, exists }), through(args), `${platform}: none on PATH`);
    assert.deepEqual(pnpmCommand(args, { platform, path: "", execPath, exists }), through(args), `${platform}: empty PATH`);
    assert.deepEqual(pnpmCommand(["-s", "storytree", "arc", "list"], { platform, path: "/usr/bin", execPath, exists }), through(["-s", "storytree", "arc", "list"]), `${platform}: its arguments follow pnpm`);
  }
});

test("3.57 · on Windows the pnpm command is unchanged, whether or not PATH holds a pnpm", async () => {
  const { pnpmCommand } = await import("./pnpm.mjs");
  const exists = () => false;
  assert.deepEqual(pnpmCommand(args, { platform: "win32", path: "C:\\bin", execPath: "C:\\node\\node.exe", exists }), ["pnpm", args]);
  assert.deepEqual(pnpmCommand(args, { platform: "win32", path: "C:\\bin", execPath: "C:\\node\\node.exe", exists: () => true }), ["pnpm", args]);
});

const lookup = (rest) => through(rest);

test("3.57 · the lane runner's storytree command on Linux takes its pnpm from that lookup, so a PATH without pnpm runs it through corepack; Windows and another project's command are untouched", () => {
  assert.deepEqual(storytreeCommand(["arc", "list"], "linux", "storytree", ["storytree"], lookup), through(["-s", "storytree", "arc", "list"]));
  assert.deepEqual(storytreeCommand(["arc", "list"], "win32", "storytree", ["storytree"], lookup)[0], process.execPath, "Windows still reaches storytree through node");
  assert.deepEqual(storytreeCommand(["arc", "list"], "linux", "storytree-website", ["/bin/st", "--quiet"], lookup), ["/bin/st", ["--quiet", "arc", "list"]], "another project's installed command is untouched");
});

test("3.57 · the checkout's install takes its pnpm from that lookup, so a PATH without pnpm installs through corepack", async () => {
  const ran = [];
  await prepareCheckout({ repo: "/repo", pnpm: lookup, exec: async (command, rest) => { ran.push([command, rest]); return { stdout: "git@github.com:storytree-ai/storytree.git" }; } });
  assert.deepEqual(ran.filter(([command]) => command !== "git"), [through(args)]);
});

test("3.57 · the watcher's release doors read a question's open or closed state through the pnpm lookup, so a PATH without pnpm asks corepack: open on an open question, closed on a settled one and on a retired one", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "watch-question-open-"));
  t.after(() => removeTemp(dir));
  const shown = {
    question_open: "Which engine?  [question_open]\nOn arc_a, open.\n",
    question_settled: "Which engine?  [question_settled]\nOn arc_a, settled, settled 2026-12-01T10:00:00Z by owner.\n",
    question_retired: "Which engine?  [question_retired]\nOn arc_a, retired.\n",
  };
  const asked = [];
  const box = boxDefaults({ home: dir, env: { LANES_DIR: dir }, pnpm: lookup, exec: async (command, rest) => {
    asked.push([command, rest]);
    return { stdout: shown[rest.at(-1)] };
  } });
  assert.equal(await box.questionOpen("question_open"), true);
  assert.equal(await box.questionOpen("question_settled"), false);
  assert.equal(await box.questionOpen("question_retired"), false);
  assert.deepEqual(asked, ["question_open", "question_settled", "question_retired"].map((id) => through(["-s", "storytree", "question", "show", id])));
});
