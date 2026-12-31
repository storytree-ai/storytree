import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tsx = import.meta.resolve("tsx");
const browserReporter = fileURLToPath(new URL("./browser-running-reporter.mjs", import.meta.url));

export function nodeCommand({ args, files, guard, report }) {
  if (report !== undefined) guard.push("--test-reporter=junit", `--test-reporter-destination=${report}`);
  const options = args.filter((arg) => arg.startsWith("-"));
  const named = args.filter((arg) => !arg.startsWith("-"));
  return { args: ["--import", tsx, "--test", ...guard, ...options, ...named, ...files], env: {} };
}

export function browserCommand(browser, { root, files, args, results, timeoutMs, sequence }) {
  const output = path.join(root, ".pgtest", "browser-tests", `${process.pid}-${sequence}`);
  const titles = args.filter((arg) => arg.startsWith("--test-name-pattern=")).map((arg) => arg.slice("--test-name-pattern=".length));
  return { ...browser({ root, files, output, results, timeoutMs, titles, reporters: [browserReporter] }), output };
}

export function removeOutput(folder) {
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch (error) {
    console.error(`test harness: could not remove ${folder}: ${error.message}`);
  }
}
