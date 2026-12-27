import assert from "node:assert/strict";
import { lstat, mkdir, readdir as readNames, readFile, rm, symlink, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";

import { withTempDir } from "@storytree/project-and-caller/testing/folders";

import { sweepBenches } from "./benches.js";

const NOW = new Date("2026-12-08T12:00:00Z");
const CLOSED: Record<string, string | undefined> = {
  increment_closed31: "2026-11-07",
  increment_closed30: "2026-11-08",
  increment_closed29: "2026-11-09",
  increment_long_ago: "2026-01-01",
  increment_unclosed: undefined,
};
const closedOn = async (study: string): Promise<string | undefined> => CLOSED[study];

async function fill(folder: string, outside: string): Promise<void> {
  await mkdir(path.join(folder, "agent-home", "nested"), { recursive: true });
  await writeFile(path.join(folder, "agent-home", "nested", "file.txt"), "home");
  await writeFile(path.join(folder, "clone.bin"), "clone");
  await symlink(outside, path.join(folder, "link"), "dir");
  await writeFile(path.join(folder, "design.md"), "design");
  await writeFile(path.join(folder, "findings.md"), "findings");
  await mkdir(path.join(folder, "results"));
  await writeFile(path.join(folder, "results", "data.csv"), "1,2");
}

async function bench(root: string, name: string, manifest: string): Promise<string> {
  const folder = path.join(root, name);
  const outside = path.join(root, "..", "outside", name);
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(outside, "keep.txt"), "target");
  await fill(folder, outside);
  await writeFile(path.join(folder, "BENCH.json"), manifest);
  return folder;
}

const manifestOf = (study: string, ...names: string[]): string => JSON.stringify({ study, bench: ["agent-home", "clone.bin", "link", "absent", ...names] });

async function tree(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (folder: string): Promise<void> => {
    for (const entry of await readNames(folder, { withFileTypes: true })) {
      const here = path.join(folder, entry.name);
      found.push(here);
      if (entry.isDirectory()) await walk(here);
    }
  };
  await walk(root);
  return found.sort();
}

const readdir = async (folder: string): Promise<string[]> => (await readNames(folder)).sort();

async function sparse(file: string, bytes: number): Promise<void> {
  await writeFile(file, "");
  await truncate(file, bytes);
}

const WHOLE = ["BENCH.json", "agent-home", "clone.bin", "design.md", "findings.md", "link", "results"];

test("9.1 · A bench sweep deletes the names a folder's BENCH.json lists only once its study closed 30 days ago, and keeps BENCH.json and every name it does not list", async () => {
  await withTempDir(async (home) => {
    const goes = path.join(home, "experiments");
    const stays = path.join(home, "lanes");
    const due31 = await bench(goes, "due31", manifestOf("increment_closed31"));
    const due30 = await bench(goes, "due30", manifestOf("increment_closed30"));
    const early = await bench(stays, "early29", manifestOf("increment_closed29"));
    const open = await bench(stays, "unclosed", manifestOf("increment_unclosed"));
    const unknown = await bench(stays, "unknown", manifestOf("increment_nobody_knows"));
    const refusedFolders: Record<string, string> = {};
    const refusals: Record<string, string> = {
      "parent-path": manifestOf("increment_long_ago", "../x"),
      "inner-path": manifestOf("increment_long_ago", "a/b"),
      "manifest-itself": manifestOf("increment_long_ago", "BENCH.json"),
      "dot": manifestOf("increment_long_ago", "."),
      "dot-dot": manifestOf("increment_long_ago", ".."),
      "empty": manifestOf("increment_long_ago", ""),
      "no-study": JSON.stringify({ bench: ["agent-home", "clone.bin"] }),
      "no-parse": "{ not json",
    };
    await writeFile(path.join(stays, "x"), "a sibling the manifest must not reach");
    for (const [name, manifest] of Object.entries(refusals)) refusedFolders[name] = await bench(stays, name, manifest);
    await mkdir(path.join(refusedFolders["inner-path"]!, "a"));
    await writeFile(path.join(refusedFolders["inner-path"]!, "a", "b"), "inside a");
    const staysBefore = await tree(stays);
    const outsideBefore = await tree(path.join(home, "outside"));

    const sweep = await sweepBenches({ under: [goes, path.join(home, "missing"), stays], now: NOW, apply: true, closedOn });

    assert.deepEqual(await readdir(due31), ["BENCH.json", "design.md", "findings.md", "results"], "the 31-day bench lost its listed names and nothing else");
    assert.deepEqual(await readdir(due30), ["BENCH.json", "design.md", "findings.md", "results"], "a study closed exactly 30 days ago is due");
    for (const [folder, study] of [[due31, "increment_closed31"], [due30, "increment_closed30"]] as const) {
      assert.equal(await readFile(path.join(folder, "BENCH.json"), "utf8"), manifestOf(study), "BENCH.json is kept as it was");
      assert.equal(await readFile(path.join(folder, "results", "data.csv"), "utf8"), "1,2", "an unlisted folder is whole");
      const target = path.join(path.dirname(folder), "..", "outside", path.basename(folder));
      assert.equal(await readFile(path.join(target, "keep.txt"), "utf8"), "target", "what the removed link pointed at stays");
      await assert.rejects(lstat(path.join(folder, "link")), { code: "ENOENT" }, "the link itself is gone");
    }
    for (const folder of [early, open, unknown]) assert.deepEqual(await readdir(folder), WHOLE, `${folder} loses nothing`);
    assert.deepEqual(await tree(stays), staysBefore, "a study not due, not closed, not found, or a refused manifest loses nothing");
    assert.deepEqual(await tree(path.join(home, "outside")), outsideBefore, "no link's target loses anything");

    const byFolder = (one: { folder: string }, other: { folder: string }): number => one.folder.localeCompare(other.folder);
    const shown = sweep.benches.map(({ bytes: _bytes, ...rest }) => ({ ...rest, names: [...rest.names].sort() })).sort(byFolder);
    assert.deepEqual(shown, [
      { folder: due30, study: "increment_closed30", closed: "2026-11-08", due: "2026-12-08", names: ["agent-home", "clone.bin", "link"] },
      { folder: due31, study: "increment_closed31", closed: "2026-11-07", due: "2026-12-07", names: ["agent-home", "clone.bin", "link"] },
      { folder: early, study: "increment_closed29", closed: "2026-11-09", due: "2026-12-09", names: [] },
      { folder: open, study: "increment_unclosed", names: [] },
      { folder: unknown, study: "increment_nobody_knows", names: [] },
    ].sort(byFolder));

    assert.deepEqual(sweep.refused.map((one) => one.folder).sort(), Object.values(refusedFolders).sort(), "each bad manifest is refused for its folder");
    for (const one of sweep.refused) assert.ok(one.reason.length > 0, `${one.folder} says why`);
    const reason = (name: string): string => sweep.refused.find((one) => one.folder === refusedFolders[name])!.reason;
    assert.ok(reason("parent-path").includes("../x"), reason("parent-path"));
    assert.ok(reason("inner-path").includes("a/b"), reason("inner-path"));
    assert.ok(reason("manifest-itself").includes("BENCH.json"), reason("manifest-itself"));
    assert.deepEqual(sweep.unmarked, [], "every folder here has a manifest");
  });
});

test("9.3 · A folder with no BENCH.json is never deleted from: one over 1 GB is listed by folder and size for the owner to look at", async () => {
  await withTempDir(async (home) => {
    const root = path.join(home, "lanes");
    const over = path.join(root, "over");
    const edge = path.join(root, "edge");
    const small = path.join(root, "small");
    for (const folder of [over, edge, small]) await mkdir(folder, { recursive: true });
    await sparse(path.join(over, "clone.bin"), 2 ** 30);
    await writeFile(path.join(over, "note.txt"), "x");
    await sparse(path.join(edge, "clone.bin"), 2 ** 30);
    await writeFile(path.join(small, "design.md"), "design");
    const before = await tree(root);
    const closedLongAgo = async (): Promise<string> => "2026-01-01";

    const sweep = await sweepBenches({ under: [root], now: NOW, apply: true, closedOn: closedLongAgo });

    assert.deepEqual(await tree(root), before, "with apply, a folder with no manifest loses nothing");
    assert.deepEqual(sweep.benches, []);
    assert.deepEqual(sweep.refused, []);
    assert.deepEqual(sweep.unmarked, [{ folder: over, bytes: 2 ** 30 + 1 }], "only the folder past 2^30 bytes is listed, with its size in bytes");

    const lower = await sweepBenches({ under: [root], now: NOW, apply: true, closedOn: closedLongAgo, listOver: 5 });
    assert.deepEqual(lower.unmarked.map((one) => one.folder).sort(), [edge, over, small].sort(), "a lower bar lists each folder past it");
    assert.deepEqual(await tree(root), before, "and still deletes nothing");
  });
});

test("9.1 · A BENCH.json that is not a plain file, is not valid JSON, names no study or lists no bench array is refused for its folder, with its own reason, and the folder is left whole", async () => {
  await withTempDir(async (home) => {
    const root = path.join(home, "lanes");
    const folders: Record<string, string> = {};
    const manifests: Record<string, string> = {
      "no-parse": "{ not json",
      "no-study": JSON.stringify({ bench: ["clone.bin"] }),
      "bench-string": JSON.stringify({ study: "increment_long_ago", bench: "clone.bin" }),
      "bench-object": JSON.stringify({ study: "increment_long_ago", bench: { 0: "clone.bin" } }),
      "bench-missing": JSON.stringify({ study: "increment_long_ago" }),
    };
    for (const [name, manifest] of Object.entries(manifests)) folders[name] = await bench(root, name, manifest);
    folders["manifest-folder"] = await bench(root, "manifest-folder", "");
    await rm(path.join(folders["manifest-folder"]!, "BENCH.json"));
    await mkdir(path.join(folders["manifest-folder"]!, "BENCH.json"));
    await writeFile(path.join(folders["manifest-folder"]!, "BENCH.json", "inside.txt"), "inside");
    folders["manifest-link"] = await bench(root, "manifest-link", "");
    await rm(path.join(folders["manifest-link"]!, "BENCH.json"));
    await writeFile(path.join(home, "real.json"), manifestOf("increment_long_ago"));
    await symlink(path.join(home, "real.json"), path.join(folders["manifest-link"]!, "BENCH.json"), "file");
    const before = await tree(root);

    const sweep = await sweepBenches({ under: [root], now: NOW, apply: true, closedOn });

    assert.deepEqual(await tree(root), before, "a refused folder loses nothing, not even through a link to a manifest");
    assert.deepEqual(sweep.benches, []);
    assert.deepEqual(sweep.unmarked, []);
    assert.deepEqual(sweep.refused.map((one) => one.folder).sort(), Object.values(folders).sort(), "each folder is refused");
    const reason = (name: string): string => sweep.refused.find((one) => one.folder === folders[name])!.reason;
    for (const name of ["manifest-folder", "manifest-link"]) {
      assert.ok(reason(name).includes("not a plain file"), `${name}: ${reason(name)}`);
    }
    assert.ok(reason("no-parse").includes("not valid JSON"), reason("no-parse"));
    assert.ok(reason("no-study").includes("names no study"), reason("no-study"));
    for (const name of ["bench-string", "bench-object", "bench-missing"]) {
      assert.ok(reason(name).includes("lists no bench names"), `${name}: ${reason(name)}`);
    }
  });
});
