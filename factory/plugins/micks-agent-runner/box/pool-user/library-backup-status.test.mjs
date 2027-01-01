import assert from "node:assert/strict";
import { existsSync, lstatSync, readdirSync, statSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import { test } from "node:test";

import { OWNER_SECRET, backupFixture } from "./fixtures/pool-user-system.mjs";

const skip = process.platform !== "linux" && "platform:linux: backup receipt permissions and symlink confinement are the Mint box's behaviour";

function controlledUmask(t) {
  const previous = process.umask(0o022);
  t.after(() => process.umask(previous));
}

function entries(folder) {
  const found = [];
  const visit = (path) => {
    if (!existsSync(path)) return;
    const stat = lstatSync(path);
    const name = relative(folder, path) || ".";
    if (stat.isSymbolicLink()) found.push(`${name} ->`);
    else if (stat.isDirectory()) {
      found.push(`${name}/`);
      for (const child of readdirSync(path).sort()) visit(join(path, child));
    } else found.push(name);
  };
  visit(folder);
  return found.sort();
}

async function receiptTree(folder) {
  const result = [];
  for (const entry of entries(folder)) {
    if (entry.endsWith("/") || entry.endsWith(" ->")) result.push(entry);
    else result.push(`${entry} ${await readFile(join(folder, entry), "utf8")}`);
  }
  return result;
}

test("40.5 · the exporter mirrors only manifest.json and uploaded.json from every valid uploaded backup, retaining the timestamp-id factory-health reads", { skip }, async (t) => {
  controlledUmask(t);
  const box = await backupFixture(t);
  const older = box.id(1, 1);
  const newer = box.id(2, 2);
  await box.receipt(join(box.source, older));
  await box.receipt(join(box.source, newer));
  await box.receipt(join(box.source, box.id(3, 3)), { uploaded: false });
  await writeFile(join(box.source, "google-credentials.json"), OWNER_SECRET);
  const done = box.run();
  assert.equal(done.status, 0, `${done.stderr}\n${done.stdout}`);
  assert.deepEqual(entries(box.destination), [
    "./",
    `${older}/`,
    `${older}/manifest.json`,
    `${older}/uploaded.json`,
    `${newer}/`,
    `${newer}/manifest.json`,
    `${newer}/uploaded.json`
  ].sort());
  for (const id of [older, newer]) {
    assert.match(id, /^[0-9]{8}T[0-9]{9}Z-[0-9a-f]{8}$/);
    for (const file of ["manifest.json", "uploaded.json"]) assert.equal(await readFile(join(box.destination, id, file), "utf8"), await readFile(join(box.source, id, file), "utf8"), `${id}/${file} is copied exactly`);
    assert.deepEqual(JSON.parse(await readFile(join(box.destination, id, "manifest.json"), "utf8")).databases, [{ name: "storytree-activity" }]);
    assert.equal(JSON.parse(await readFile(join(box.destination, id, "uploaded.json"), "utf8")).at, "2027-01-01T01:02:03.004Z");
    assert.equal(statSync(join(box.destination, id)).mode & 0o005, 0o005, "the new user can search the receipt folder");
    assert.ok(statSync(join(box.destination, id, "manifest.json")).mode & 0o004, "the new user can read the manifest");
    assert.ok(statSync(join(box.destination, id, "uploaded.json")).mode & 0o004, "the new user can read the upload receipt");
  }
  const copied = (await receiptTree(box.destination)).join("\n");
  assert.equal(copied.includes(OWNER_SECRET), false, "neither a dump nor a Google credential reaches the export");
  assert.equal(copied.includes("activity.dump"), false);
  assert.equal(copied.includes("google-credentials.json"), false);
  assert.equal(entries(box.destination).some((entry) => /tmp|\.new|\.partial/.test(entry)), false, "no atomic-write residue remains");
});

test("40.5 · the exporter creates an absent receipt destination and exports the valid source into it", { skip }, async (t) => {
  controlledUmask(t);
  const box = await backupFixture(t, { destination: false });
  const id = box.id(1, 1);
  await box.receipt(join(box.source, id));
  assert.equal(existsSync(box.destination), false, "the destination starts absent");
  const done = box.run();
  assert.equal(done.status, 0, `${done.stderr}\n${done.stdout}`);
  assert.equal(statSync(box.destination).mode & 0o777, 0o755, "the new destination is searchable");
  assert.equal(await readFile(join(box.destination, id, "manifest.json"), "utf8"), await readFile(join(box.source, id, "manifest.json"), "utf8"));
  assert.equal(await readFile(join(box.destination, id, "uploaded.json"), "utf8"), await readFile(join(box.source, id, "uploaded.json"), "utf8"));
});

test("40.5 · the exporter refuses a wrong argument count with usage and leaves existing receipts unchanged", { skip }, async (t) => {
  const box = await backupFixture(t);
  const id = box.id(1, 1);
  await box.receipt(join(box.source, id));
  const control = box.run();
  assert.equal(control.status, 0, control.stderr);
  const before = await receiptTree(box.destination);
  for (const args of [[], [box.source], [box.source, box.destination, "extra"]]) {
    const done = box.run(args);
    assert.notEqual(done.status, 0, `${args.length} arguments are refused`);
    assert.match(done.stderr, /usage: library-backup-status\.mjs <backup-folder> <receipt-folder>/);
    assert.deepEqual(await receiptTree(box.destination), before, "a usage refusal changes no receipt");
  }
});

test("40.5 · malformed names and JSON and every symlink are refused without replacing a previous good export", { skip }, async (t) => {
  const cases = [
    ["a malformed timestamp id", async (box) => box.receipt(join(box.source, "2027-01-01-not-a-backup"))],
    ["malformed manifest JSON", async (box, folder) => writeFile(join(folder, "manifest.json"), "{not-json")],
    ["a manifest without its database list", async (box, folder) => writeFile(join(folder, "manifest.json"), JSON.stringify({ databases: "storytree-activity" }))],
    ["malformed upload JSON", async (box, folder) => writeFile(join(folder, "uploaded.json"), "{not-json")],
    ["an upload receipt with no valid time", async (box, folder) => writeFile(join(folder, "uploaded.json"), JSON.stringify({ at: "not-a-time" }))],
    ["a symlinked manifest", async (box, folder) => {
      const target = join(box.root, "outside-manifest.json");
      await writeFile(target, JSON.stringify({ databases: [] }));
      await rm(join(folder, "manifest.json"));
      await symlink(target, join(folder, "manifest.json"));
    }],
    ["a symlinked backup folder", async (box, folder, id) => {
      const target = join(box.root, "outside-backup");
      await mkdir(target);
      await writeFile(join(target, "manifest.json"), JSON.stringify({ databases: [] }));
      await writeFile(join(target, "uploaded.json"), JSON.stringify({ at: "2027-01-01T01:02:03.004Z" }));
      await rm(folder, { recursive: true });
      await symlink(target, join(box.source, id));
    }],
    ["a destination receipt symlink", async (box, folder, id) => {
      const target = join(box.root, "outside-receipt");
      await mkdir(target);
      await rm(join(box.destination, id), { recursive: true });
      await symlink(target, join(box.destination, id));
    }]
  ];
  for (const [what, plant] of cases) {
    const box = await backupFixture(t);
    const id = box.id(1, 1);
    const folder = join(box.source, id);
    await box.receipt(folder);
    const control = box.run();
    assert.equal(control.status, 0, `${what}: the valid exporter control succeeds: ${control.stderr}`);
    await mkdir(join(box.destination, "previous-good"), { recursive: true });
    await writeFile(join(box.destination, "previous-good", "manifest.json"), "previous-good-content");
    await plant(box, folder, id);
    const before = await receiptTree(box.destination);
    const done = box.run();
    assert.notEqual(done.status, 0, `${what} is refused: ${done.stdout}`);
    assert.deepEqual(await receiptTree(box.destination), before, `${what}: the previous export is unchanged`);
    assert.equal(done.stdout.includes(OWNER_SECRET) || done.stderr.includes(OWNER_SECRET), false, `${what}: no secret reaches output`);
  }
});

test("40.5 · a rerun is idempotent and prunes only prior exported receipts whose source disappeared, leaving foreign files alone", { skip }, async (t) => {
  const box = await backupFixture(t);
  const kept = box.id(1, 1);
  const gone = box.id(2, 2);
  await box.receipt(join(box.source, kept));
  await box.receipt(join(box.source, gone));
  let done = box.run();
  assert.equal(done.status, 0, done.stderr);
  const before = await receiptTree(box.destination);
  done = box.run();
  assert.equal(done.status, 0, done.stderr);
  assert.deepEqual(await receiptTree(box.destination), before, "an unchanged source gives an unchanged export");
  await rm(join(box.source, gone), { recursive: true });
  await writeFile(join(box.destination, "owner-note.txt"), "not an exported receipt");
  await mkdir(join(box.destination, "foreign-folder"));
  await writeFile(join(box.destination, "foreign-folder", "manifest.json"), "foreign-content");
  done = box.run();
  assert.equal(done.status, 0, done.stderr);
  assert.equal(existsSync(join(box.destination, gone)), false, "the receipt whose source disappeared is pruned");
  assert.equal(existsSync(join(box.destination, kept, "manifest.json")), true, "the remaining source's receipt stays");
  assert.equal(await readFile(join(box.destination, "owner-note.txt"), "utf8"), "not an exported receipt");
  assert.equal(await readFile(join(box.destination, "foreign-folder", "manifest.json"), "utf8"), "foreign-content");
});
