import { spawn as spawnChild } from "node:child_process";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const logged = (line) => console.log(`test harness: ${line}`);

export function writeRunningUnits(file, { shard, running, now = Date.now, log = logged, rename = renameSync }) {
  const units = [...running].map(({ unit, startedAt }) => ({ unit, startedAt: new Date(startedAt).toISOString() }));
  try {
    writeFileSync(`${file}.next`, `${JSON.stringify({ shard, at: new Date(now()).toISOString(), running: units })}\n`);
    renameOver(rename, `${file}.next`, file);
  } catch (error) {
    log(`could not write the running units to ${file}: ${error.message}`);
  }
}

function renameOver(rename, from, to, retries = 5) {
  try {
    rename(from, to);
  } catch (error) {
    if (retries === 0 || !["EPERM", "EACCES"].includes(error.code)) throw error;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    renameOver(rename, from, to, retries - 1);
  }
}

export async function watchRunningUnits({ file, upload, stopped = () => false, pollMs = 1_000 }) {
  let uploaded;
  let slot = "a";
  while (!stopped()) {
    const content = readWhole(file);
    if (content !== undefined && content !== uploaded) {
      try {
        await upload(slot);
        uploaded = content;
        slot = slot === "a" ? "b" : "a";
      } catch (error) {
        logged(`could not upload the running units, trying again: ${error.message}`);
      }
    }
    await pause(pollMs);
  }
}

function readWhole(file) {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

const STARTING_STEP_ONLY = /^(INPUT_.*|GITHUB_(OUTPUT|ENV|PATH|STATE|STEP_SUMMARY))$/i;

export async function uploadRunningUnits({ file, name, actions, env, spawn = spawnChild, limitMs = 60_000 }) {
  const versions = path.join(actions, "actions", "upload-artifact");
  const script = readdirSync(versions).map((version) => path.join(versions, version, "dist", "upload", "index.js")).find((found) => existsSync(found));
  const inherited = Object.fromEntries(Object.entries(env).filter(([variable]) => !STARTING_STEP_ONLY.test(variable)));
  const inputs = {
    INPUT_NAME: name,
    INPUT_PATH: file,
    "INPUT_IF-NO-FILES-FOUND": "warn",
    "INPUT_RETENTION-DAYS": "1",
    "INPUT_COMPRESSION-LEVEL": "6",
    INPUT_OVERWRITE: "true",
    "INPUT_INCLUDE-HIDDEN-FILES": "true",
    INPUT_ARCHIVE: "true",
  };
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], { env: { ...inherited, ...inputs }, stdio: "ignore", windowsHide: true, timeout: limitMs, killSignal: "SIGKILL" });
    child.once("error", reject);
    child.once("close", (code, signal) => (code === 0 ? resolve() : reject(new Error(`the upload ${signal ? `was ended by ${signal}` : `exited ${code}`}`))));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { RUNNING_UNITS_FILE: file, RUNNING_UNITS_NAME: name, RUNNING_UNITS_ACTIONS: actions } = process.env;
  watchRunningUnits({ file, upload: (slot) => uploadRunningUnits({ file, name: `${name}-${slot}`, actions, env: process.env }) });
}
