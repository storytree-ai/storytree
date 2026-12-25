import { execFileSync } from "node:child_process";

import { capabilityListFor } from "../capability-list/capability-list.mjs";
import { mountedPartsFor } from "../mounted-parts/mounted-parts.mjs";

const node = (...args) => ({ command: process.execPath, args: ["--import", "tsx", ...args], shell: false });
const WHEN_TIMEOUT_MS = 90_000;

export function listed({ root }) {
  const decision = capabilityListFor(root, {});
  if (decision.run) return decision;
  const { command, args } = node("packages/repo-checks/src/door/capability-list.mjs", "--when");
  try {
    return JSON.parse(execFileSync(command, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: WHEN_TIMEOUT_MS }));
  } catch {
    return decision;
  }
}

export const gateSteps = [
  { name: "lint", command: () => node("packages/repo-checks/src/door/lint.mjs") },
  { name: "check:seed-records", command: () => node("packages/repo-checks/src/door/seed-records.mjs") },
  { name: "check:leaks", command: () => node("packages/repo-checks/src/door/leak-scan.mjs") },
  { name: "check:secrets", command: () => node("packages/repo-checks/src/door/leak-scan.mjs", "--secrets") },
  { name: "check:evidence", command: () => node("packages/repo-checks/src/door/evidence-check.mjs") },
  { name: "check:capture-runs", command: () => node("packages/repo-checks/src/door/capture-runs.mjs") },
  { name: "check:capability-list", when: listed, command: () => node("packages/repo-checks/src/door/capability-list.mjs") },
  { name: "check:mounted-parts", when: (options) => mountedPartsFor(options), command: () => node("packages/repo-checks/src/door/mounted-parts.mjs") },
  { name: "fyi:comment-hatches", command: () => node("packages/repo-checks/src/door/comment-hatches.mjs") },
];
