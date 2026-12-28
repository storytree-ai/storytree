import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { allocationProblems } from "@storytree/repo-checks/allocation-rule";
import { packageProblems, type Declarations, type Edge } from "@storytree/repo-checks/package-rule";

import { graduatedChecks, type GraduatedCheck, type GraduatedReport } from "../code-review/graduated/graduated.js";
import { placementReport, type PlacementFrame, type PlacementReport, type PlacementSettings } from "./placement.js";

export type CheckDeclarations = Omit<Declarations, "frames"> & { readonly frames?: readonly PlacementFrame[]; readonly placement?: PlacementSettings };

export interface CheckReport {
  readonly passed: boolean;
  readonly packageRule: readonly string[];
  readonly allocationRule: readonly string[];
  readonly graduated: GraduatedReport;
  readonly placement?: PlacementReport;
  readonly text: string;
}

export function checkoutOf(folder: string): string {
  try {
    return execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, windowsHide: true }).trim() || folder;
  } catch {
    return folder;
  }
}

export function declarationsOf(root: string): CheckDeclarations {
  const file = path.join(root, "storytree.check.json");
  if (!existsSync(file)) return {};
  const { frames, edges, placement } = JSON.parse(readFileSync(file, "utf8")) as { frames?: CheckDeclarations["frames"]; edges?: readonly Edge[]; placement?: PlacementSettings };
  return { ...(frames === undefined ? {} : { frames }), ...(edges === undefined ? {} : { edges: { edges } }), ...(placement === undefined ? {} : { placement }) };
}

export async function check(root: string, declared: CheckDeclarations = declarationsOf(root)): Promise<CheckReport> {
  const packageRule = packageProblems(root, declared);
  const allocationRule = await allocationProblems(root, declared.stories);
  const graduated = graduatedChecks(root);
  const placement = declared.placement?.off === true ? undefined : await placementReport(root, declared);
  const tripsOf = (name: GraduatedCheck) => (graduated.ran ? graduated.trips.filter(({ check }) => check === name) : []);
  const trips = tripsOf("self-equal-assertion").map(({ file, line }) => `${file}:${line} asserts an expression equal to itself, so it can never fail.`);
  const skips = tripsOf("unkinded-skip").map(({ file, line, test }) => `${file}:${line} skips ${test === undefined ? "a test" : `"${test}"`} with no reason led by its kind (owner:, platform:<os>: or another), so it reads as other.`);
  const passed = packageRule.length === 0 && allocationRule.length === 0 && trips.length === 0 && skips.length === 0;
  const said = (name: string, kept: string, problems: readonly string[]) =>
    problems.length === 0 ? [`${name}: kept (${kept}).`] : [`${name}: ${problems.length} ${problems.length === 1 ? "problem" : "problems"}.`, ...problems.map((problem) => `  - ${problem}`)];
  const text = [
    ...said("The package rule", "one package per story, roads one way", packageRule),
    ...said("The allocation rule", "every source file is reached by a numbered test", allocationRule),
    ...(graduated.ran ? said("The self-equal assertion check", "no changed file asserts an expression equal to itself", trips) : [`The self-equal assertion check: not run (${graduated.reason})`]),
    ...(graduated.ran ? said("The unkinded skip check", "every skip in a changed test file gives a reason led by its kind", skips) : [`The unkinded skip check: not run (${graduated.reason})`]),
    ...(placement === undefined ? [] : [placement.text]),
    passed ? "storytree check passed." : "storytree check failed: fix each problem above, then run it again.",
  ].join("\n");
  return { passed, packageRule, allocationRule, graduated, ...(placement === undefined ? {} : { placement }), text };
}
