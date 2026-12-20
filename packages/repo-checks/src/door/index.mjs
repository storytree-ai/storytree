import { capabilityListFor } from "../capability-list/capability-list.mjs";
import { mountedPartsFor } from "../mounted-parts/mounted-parts.mjs";

const node = (...args) => ({ command: process.execPath, args: ["--import", "tsx", ...args], shell: false });
export const listed = ({ root }) => capabilityListFor(root, {});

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
