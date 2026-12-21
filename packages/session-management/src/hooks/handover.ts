import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { worktreeRoot } from "../activity/branch.js";
import { refusalAnswer } from "./edit-gate.js";

const SKILLS = ["merge-ceremony", "pre-merge-librarian-pass"] as const;

const HANDOVER = /(?:^|[\s"'/\\])watch\.mjs["']?\s+handover\s+(\d+)\s+\S/;

export function handoverIn(command: string): number | undefined {
  const pull = HANDOVER.exec(command)?.[1];
  return pull === undefined ? undefined : Number(pull);
}

export function handoverGuard(harness: string, session: string, folder: string, command: string, home: string): string | undefined {
  const pull = handoverIn(command);
  const root = worktreeRoot(folder);
  if (pull === undefined || root === undefined) return undefined;
  const named = SKILLS.filter((skill) => existsSync(path.join(root, ".claude", "skills", skill, "SKILL.md")));
  if (named.length === 0) return undefined;
  const held = path.join(home, "handovers-held", encodeURIComponent(session), encodeURIComponent(root), String(pull));
  if (existsSync(held)) return undefined;
  mkdirSync(path.dirname(held), { recursive: true });
  writeFileSync(held, "");
  const skills = named.map((skill) => `\`${skill}\``).join(" and ");
  return refusalAnswer(
    harness,
    `[storytree] Refused once: this is your first hand-over of pull request #${pull} in this session, and the hand-over is your last act. Invoke the ${skills} skill${named.length === 1 ? "" : "s"} now and finish whatever they say is not yet done. If the pull request is already open and the librarian pass has not run, hold it while you do (make it a draft, or add the hold label) and make it ready after. Then run the hand-over again: it passes.`,
  );
}
