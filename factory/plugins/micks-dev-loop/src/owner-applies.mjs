import path from "node:path";
import { fileURLToPath } from "node:url";

import { reach } from "./reach.mjs";

export const OWNER_APPLIED = ["infra/ci-health", "infra/evidence-bucket", "infra/lane-report-bucket", "infra/website-publish"];

export async function changedIn(checkout) {
  return (await reach(checkout, "@storytree/base-dev-loop/test-scope")).changedFiles;
}

export function ownerAppliedChanges(files) {
  const changes = [];
  for (const folder of OWNER_APPLIED) {
    const inside = files.filter((file) => file.startsWith(`${folder}/`) && !file.endsWith(".md"));
    if (inside.length > 0) changes.push({ folder, files: inside });
  }
  return changes;
}

export function unwaitedApplies(changes, waitsFor) {
  const notes = Object.values(waitsFor ?? {}).flat().filter(({ releaser, holds }) => releaser === "owner" && holds).map(({ note }) => note);
  return changes.filter(({ folder }) => !notes.some((note) => note.includes(folder)));
}

export function ownerAppliesFor(root, changed) {
  try {
    const changes = ownerAppliedChanges(changed(root));
    if (changes.length === 0) return { run: false, reason: "no owner-applied infra folder changed" };
    return { run: true, reason: `${changes.map(({ folder }) => folder).join(", ")} changed` };
  } catch {
    return { run: true, reason: "Git cannot say what this branch changes; checking conservatively" };
  }
}

export function ownerAppliesReport(changes, missing) {
  if (changes === undefined) return { code: 1, error: "Git cannot say what this branch changes, so whether it changes an owner-applied folder cannot be checked." };
  if (changes.length === 0) return { code: 0, text: "this branch changes no owner-applied infra folder" };
  if (missing === undefined) return { code: 1 };
  if (missing.length === 0) return { code: 0, text: `an owner wait names each owner-applied folder this branch changes (${changes.map(({ folder }) => folder).join(", ")})` };
  const lines = missing.map(({ folder, files }) => `  ${folder}: ${files.join(", ")}`);
  return { code: 1, error: `This branch changes folders the owner applies by hand, and no owner wait names them:\n${lines.join("\n")}\nPark an owner-action increment born waiting on him, its note naming the folder, this branch and the plan to run, for example:\n  pnpm storytree arc increment new --arc <arc> --title "Apply ${missing[0].folder}" --objective "main and the live cloud agree" --body @apply.txt --wait-for owner --wait-note "After <branch> merges, apply ${missing[0].folder}: terraform plan, then apply"\nThen run the gate again.` };
}

export async function checkOwnerApplies(root, withWaits, { changed, log = console.log, error = console.error }) {
  let changes;
  try {
    changes = ownerAppliedChanges(changed(root));
  } catch {}
  const missing = changes?.length > 0 ? await withWaits((waitsFor) => unwaitedApplies(changes, waitsFor)) : [];
  const report = ownerAppliesReport(changes, missing);
  if (report.text !== undefined) log(report.text);
  if (report.error !== undefined) error(report.error);
  return report.code;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const changed = await changedIn(root);
  if (process.argv.includes("--when")) console.log(JSON.stringify(ownerAppliesFor(root, changed)));
  else {
    const { withLibrary } = await reach(root, "@storytree/repo-checks/library-reach");
    const { workRecords } = await import("@storytree/work-records");
    const withWaits = (read) => withLibrary(async (library) => read((await workRecords(library).holds()).waitsFor), "pnpm gate");
    process.exitCode = await checkOwnerApplies(root, withWaits, { changed });
  }
}
