import assert from "node:assert/strict";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";

import { APP, KEYS } from "./fixtures/github-app.mjs";
import { AGENT, COPY, HELPER, KEPT, PLUGIN, SOCKET, UNIT, installed, sandbox, within } from "./fixtures/token-helper-installer.mjs";

const skip = process.platform !== "linux" && "platform:linux: box/token-helper/install.sh is the Mint box's bash script";
const UNIT_SOURCE = join(PLUGIN, "box", "token-helper", `${HELPER}.service`);
const linkIn = (home) => join(home, ".storytree", "github-app", "helper.sock");
const said = (commands) => commands.map((words) => words.join(" ")).join("\n");
const startsService = (words) => words[0] === "systemctl" && words.some((word) => word === HELPER || word === `${HELPER}.service`)
  && (words.some((word) => ["start", "restart", "reload-or-restart"].includes(word)) || words.includes("--now"));
const linksSocket = (words) => words.includes("ln") && words.includes(SOCKET);
const appends = (words) => words.includes("-aG") || ((words.includes("-a") || words.includes("--append")) && (words.includes("-G") || words.includes("--groups")));
const joinsGroup = (words) => words[0] === "usermod" && appends(words) && words.includes(HELPER) && words.at(-1) === AGENT;
const enablesService = (words) => words[0] === "systemctl" && words.includes("enable") && words.some((word) => word === HELPER || word === `${HELPER}.service`);

test("20.9 · without --apply the installer prints its commands and runs none of them, changing nothing", { skip }, async (t) => {
  const box = await sandbox(t);
  const before = await box.contents();
  for (const [file, text] of [["automation.json", JSON.stringify(APP)], ["automation.pem", KEYS.privateKey]]) {
    assert.ok(before.includes(`${join(box.appFiles, file)} ${Buffer.from(text).toString("base64")}`), `what is compared holds ${file} and its contents`);
  }
  const printed = await box.dryRun();
  assert.ok(printed.lines.length > 0, "the dry run prints its commands");
  assert.deepEqual(printed.calls, [], "no system command ran");
  assert.deepEqual(await box.contents(), before);
});

test("20.9 · with --apply the installer runs exactly the commands its dry run printed, in that order", { skip }, async (t) => {
  const box = await sandbox(t);
  const applied = await box.apply();
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(applied.calls, applied.printed);
});

test("20.9 · the commands make the helper's own system user, add the agents' user to its group, copy node and the helper's files to a folder root owns, put the App's two files in a folder only the helper's user can read, install, enable and start the service, then link helper.sock into the agents' user's App folder", { skip }, async (t) => {
  const box = await sandbox(t);
  const applied = await box.apply();
  assert.equal(applied.status, 0, applied.stderr);
  const commands = applied.printed;
  const entries = installed(commands, box);
  const listed = said(commands);

  const userAt = commands.findIndex((words) => ["useradd", "adduser"].includes(words[0]) && words.includes(HELPER));
  assert.ok(userAt >= 0, `makes the user ${HELPER}: ${listed}`);
  assert.ok(commands[userAt].some((word) => word === "--system" || /^-[a-zA-Z]*r/.test(word)), `a system user: ${commands[userAt].join(" ")}`);

  const node = entries.get(join(COPY, "node"));
  assert.equal(node?.source, realpathSync(box.chosenNode), `copies the node it was given to ${COPY}/node: ${listed}`);
  assert.ok(node.mode & 0o111, "node can be run");
  for (const file of ["app-token.mjs", "token-helper.mjs"]) {
    assert.equal(entries.get(join(COPY, file))?.source, join(PLUGIN, "src", file), `copies ${file}: ${listed}`);
  }
  for (const [path, entry] of entries) {
    if (within(path, COPY)) assert.deepEqual([entry.owner, entry.mode & 0o022], ["root", 0], `${path} is root's to change`);
  }
  const folder = entries.get(COPY);
  assert.deepEqual([folder?.folder, folder?.owner, folder?.mode & 0o022], [true, "root", 0], `makes ${COPY} itself, a folder root's to change: ${listed}`);
  const copiedAt = [...entries].flatMap(([path, entry]) => path !== COPY && within(path, COPY) ? [entry.at] : []);
  assert.ok(folder.made < Math.min(...copiedAt), `${COPY} is made before anything is put in it: ${listed}`);

  const kept = entries.get(KEPT);
  assert.deepEqual([kept?.owner, kept?.mode.toString(8)], [HELPER, "700"], `the App files' folder is the helper's alone: ${listed}`);
  for (const file of ["automation.json", "automation.pem"]) {
    const entry = entries.get(join(KEPT, file));
    assert.equal(entry?.source, join(box.appFiles, file), `puts ${file} there: ${listed}`);
    assert.equal(entry.owner, HELPER, `${file} is the helper's to read`);
    assert.ok(entry.mode & 0o400, `${file} can be read by the helper`);
  }
  assert.equal(entries.get(join(KEPT, "automation.pem")).mode.toString(8), "600", "the helper takes the key at 0600 only");

  const unit = entries.get(UNIT);
  assert.equal(unit?.source, UNIT_SOURCE, `installs the service file: ${listed}`);
  const startAt = commands.findIndex(startsService);
  assert.ok(startAt >= 0, `starts the service: ${listed}`);
  const linkAt = commands.findIndex(linksSocket);
  assert.ok(linkAt >= 0, `links the socket: ${listed}`);
  assert.equal(commands[linkAt].at(-1), linkIn(box.home), "the link is helper.sock in the agents' user's App folder");
  assert.equal(readlinkSync(linkIn(box.home)), SOCKET, "and it is there after --apply, its folder made first");
  for (const made of [join(box.home, ".storytree"), join(box.home, ".storytree", "github-app")]) {
    assert.equal(entries.get(made)?.owner, AGENT, `${made}, made in the agents' user's home, is that user's`);
  }

  const placed = [...entries.values()].flatMap((entry) => entry.at === undefined ? [] : [entry.at]);
  assert.ok(userAt < Math.min(...placed), `the user is made before anything is put anywhere: ${listed}`);
  assert.ok(Math.max(...placed) < startAt, `every file is in place before the service starts: ${listed}`);
  assert.ok(startAt < linkAt, `the link is made once the service is started: ${listed}`);
  const joinAt = commands.findIndex(joinsGroup);
  assert.ok(joinAt >= 0, `adds the agents' user to the helper's group, keeping its others: ${listed}`);
  assert.ok(userAt < joinAt && joinAt < startAt, `the agents' user joins once the group is there and before the service starts and is linked: ${listed}`);
  assert.ok(commands.some(enablesService), `the service is enabled for the next boot: ${listed}`);
});

test("20.9 · the service it installs runs as the helper's own user, running the copied node on the copied helper with the folder the App's files were put in and the socket that is linked, its socket's folder open to the helper's group and nobody else", { skip }, async () => {
  const unit = await readFile(UNIT_SOURCE, "utf8");
  const value = (key) => unit.split("\n").map((line) => line.trim()).filter((line) => line.startsWith(`${key}=`)).map((line) => line.slice(key.length + 1).trim());
  assert.deepEqual(value("User"), [HELPER]);
  assert.deepEqual(value("ExecStart"), [`${COPY}/node ${COPY}/token-helper.mjs ${KEPT} ${SOCKET}`]);
  assert.deepEqual(value("RuntimeDirectory").map((name) => join("/run", name)), [dirname(SOCKET)]);
  assert.deepEqual(value("RuntimeDirectoryMode"), ["0750"]);
  assert.deepEqual(value("Group").filter((group) => group !== HELPER), [], "the folder's group is the helper's own");
});

test("20.9 · without --node the node on PATH is the one copied", { skip }, async (t) => {
  const box = await sandbox(t);
  const { commands } = await box.dryRun(["--agents", AGENT, "--app-files", box.appFiles]);
  assert.equal(installed(commands, box).get(join(COPY, "node"))?.source, realpathSync(process.execPath), said(commands));
});

test("20.9 · --apply stops at the first command that fails, whichever it is, running none after it and exiting non-zero", { skip }, async (t) => {
  const box = await sandbox(t);
  const { commands } = await box.dryRun();
  for (let failAt = 1; failAt <= commands.length; failAt++) {
    await box.reset();
    const applied = await box.apply(box.installArgs, { failAt });
    const failing = `command ${failAt}, ${commands[failAt - 1].join(" ")}`;
    assert.notEqual(applied.status, 0, `${failing}: the failure is the installer's too`);
    assert.deepEqual(applied.calls, commands.slice(0, failAt), `${failing}: nothing after it ran`);
  }
});

test("20.9 · --apply can be run again over its own install", { skip }, async (t) => {
  const box = await sandbox(t);
  const first = await box.apply();
  assert.equal(first.status, 0, first.stderr);
  const again = await box.apply();
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(again.calls, again.printed);
  assert.equal(again.printed.some((words) => words[0] === "useradd"), false, "the user that is there is not made again");
  assert.equal(readlinkSync(linkIn(box.home)), SOCKET);
});

test("20.9 · a mistyped argument or none, an unknown agents' user, a missing App file or no node is refused before any command, with and without --apply", { skip }, async (t) => {
  const box = await sandbox(t);
  await box.dryRun(["--agents", AGENT, "--app-files", box.appFiles]);

  const refused = async (what, subject, args, options) => {
    for (const all of [args, [...args, "--apply"]]) {
      const done = await subject.run(all, options);
      assert.ok(done.status > 0, `${what}: refused (${all.join(" ")}), not left running: status ${done.status}`);
      assert.deepEqual(done.calls, [], `${what}: no command ran`);
      assert.equal(done.stdout, "", `${what}: no command printed`);
      assert.ok(done.stderr.trim(), `${what}: says why`);
    }
  };

  await refused("a mistyped argument", box, [...box.installArgs, "--aply"]);
  await refused("no argument at all", box, []);
  await refused("an unknown agents' user", box, ["--agents", "nobody-of-that-name", "--app-files", box.appFiles]);
  await refused("an unknown agents' user, undoing", box, ["--undo", "--agents", "nobody-of-that-name"]);
  await refused("a --node that is not there", box, ["--agents", AGENT, "--app-files", box.appFiles, "--node", join(dirname(box.chosenNode), "no-such-node")]);
  await refused("no node on PATH and none named", box, ["--agents", AGENT, "--app-files", box.appFiles], { withNode: false });
  for (const missing of ["automation.json", "automation.pem"]) {
    const bare = await sandbox(t);
    await bare.dryRun();
    await rm(join(bare.appFiles, missing));
    await refused(`no ${missing}`, bare, bare.installArgs);
  }
});

test("20.9 · --undo prints the commands that remove the link, the service and the copy and runs none; with --apply it runs those, leaving the App's files and the helper's user", { skip }, async (t) => {
  const box = await sandbox(t);
  const install = await box.apply();
  assert.equal(install.status, 0, install.stderr);
  const undo = ["--undo", "--agents", AGENT];
  const before = await box.contents();
  assert.ok(before.includes(`${linkIn(box.home)} -> ${SOCKET}`), "what is compared holds the link");
  const printed = await box.dryRun(undo);
  assert.deepEqual(printed.calls, [], "the dry run ran nothing");
  assert.deepEqual(await box.contents(), before, "the dry run changed nothing");

  const applied = await box.apply(undo);
  assert.equal(applied.status, 0, applied.stderr);
  assert.deepEqual(applied.calls, applied.printed);
  const commands = applied.printed;
  const listed = said(commands);
  const removes = (words) => words.includes("rm") || words.includes("unlink");
  const removed = commands.filter(removes).flatMap((words) => words.slice(1).filter((word) => word.startsWith("/")));

  assert.throws(() => lstatSync(linkIn(box.home)), { code: "ENOENT" }, `the link is gone: ${listed}`);
  assert.ok(removed.includes(UNIT), `removes the service file: ${listed}`);
  assert.ok(commands.some((words) => words[0] === "systemctl" && words.some((word) => word === HELPER || word === `${HELPER}.service`)
    && (words.includes("stop") || (words.includes("disable") && words.includes("--now")))), `stops the service: ${listed}`);
  assert.ok(removed.includes(COPY), `removes the copy: ${listed}`);

  const staying = [KEPT, box.appFiles, linkIn(box.home).replace(/\/helper\.sock$/, "")];
  for (const path of removed) {
    for (const stays of staying) assert.equal(within(stays, path) || within(path, KEPT) || within(path, box.appFiles), false, `${path} would take ${stays} with it: ${listed}`);
  }
  assert.equal(commands.some((words) => ["userdel", "deluser"].includes(words[0]) || words.includes("clean")), false, `the helper's user and its files stay: ${listed}`);
});
