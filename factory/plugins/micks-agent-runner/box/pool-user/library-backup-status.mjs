import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { renameIntoPlace } from "@storytree/file-replacement";

const ID = /^[0-9]{8}T[0-9]{9}Z-[0-9a-f]{8}$/;
const FILES = ["manifest.json", "uploaded.json"];

function refused(message) {
  throw new Error(`library-backup-status: ${message}`);
}

async function directory(path, label) {
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || !stat.isDirectory()) refused(`${label} is not a real directory`);
}

async function receipt(source, id) {
  const folder = join(source, id);
  await directory(folder, id);
  const uploadedPath = join(folder, "uploaded.json");
  let uploaded;
  try {
    uploaded = await lstat(uploadedPath);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  const contents = {};
  for (const name of FILES) {
    const path = join(folder, name);
    const stat = await lstat(path);
    if (stat.isSymbolicLink() || !stat.isFile()) refused(`${id}/${name} is not a regular file`);
    const text = await readFile(path, "utf8");
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      refused(`${id}/${name} is malformed JSON`);
    }
    if (name === "manifest.json" && (!value || !Array.isArray(value.databases))) refused(`${id}/${name} has no database list`);
    if (name === "uploaded.json" && (!value || typeof value.at !== "string" || !Number.isFinite(Date.parse(value.at)))) refused(`${id}/${name} has no valid upload time`);
    contents[name] = text;
  }
  return contents;
}

async function writeReceipt(destination, id, contents) {
  const folder = join(destination, id);
  await mkdir(folder, { recursive: true, mode: 0o755 });
  await directory(folder, `destination ${id}`);
  for (const name of FILES) {
    const path = join(folder, name);
    const temporary = join(folder, `.${name}.${process.pid}.new`);
    try {
      await writeFile(temporary, contents[name], { mode: 0o644, flag: "wx" });
      await renameIntoPlace(temporary, path);
    } finally {
      await rm(temporary, { force: true });
    }
  }
}

export async function exportAll(source, destination) {
  await directory(source, "backup source");
  const entries = await readdir(source, { withFileTypes: true });
  const receipts = new Map();
  for (const entry of entries) {
    if (entry.isSymbolicLink()) refused(`${entry.name} is a symlink`);
    if (!entry.isDirectory()) continue;
    if (!ID.test(entry.name)) refused(`${entry.name} is not a timestamp id`);
    const contents = await receipt(source, entry.name);
    if (contents) receipts.set(entry.name, contents);
  }
  const destinationEntries = await readdir(destination, { withFileTypes: true }).catch(async (error) => {
    if (error?.code !== "ENOENT") throw error;
    await mkdir(destination, { recursive: true, mode: 0o755 });
    return [];
  });
  await directory(destination, "receipt destination");
  for (const entry of destinationEntries) {
    if (entry.isSymbolicLink() && ID.test(entry.name)) refused(`destination ${entry.name} is a symlink`);
  }
  for (const [id, contents] of receipts) await writeReceipt(destination, id, contents);
  for (const entry of await readdir(destination, { withFileTypes: true })) {
    if (ID.test(entry.name) && !receipts.has(entry.name)) await rm(join(destination, entry.name), { recursive: true, force: true });
  }
}

export async function main(args = process.argv.slice(2)) {
  if (args.length !== 2) refused("usage: library-backup-status.mjs <backup-folder> <receipt-folder>");
  await exportAll(args[0], args[1]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
