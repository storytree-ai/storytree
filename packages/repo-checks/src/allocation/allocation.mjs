import { allocationProblems as problemsOf } from "../rules/allocation-rule/allocation-rule.ts";
import { pluginStories } from "../rules/package-rule/package-rule.ts";
import { staleBrowserCoverage } from "./coverage-map.mjs";
import { STORIES } from "../package-boundaries/package-boundaries.mjs";

export async function allocationProblems(root) {
  return [...await problemsOf(root, STORIES, { undeclaredFails: true }), ...staleBrowserCoverage(root, [...STORIES, ...pluginStories(root).map(({ id }) => id)])];
}
