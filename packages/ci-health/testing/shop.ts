import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { contractHealth } from "@storytree/contract-health";
import { connect, type Library, type Storytree } from "@storytree/library";
import { removeTemp } from "@storytree/test-waits";

import type { GitHub } from "../src/read-ci/read-ci.js";

export async function shopLibrary(t: { after(fn: () => Promise<void>): void }): Promise<{ storytree: Storytree; project: string; library: Library; contracts: string[] }> {
  const url = process.env.STORYTREE_TEST_PG_URL;
  if (url === undefined) throw new Error("run the tests via `pnpm test`, which starts a local Postgres");
  const storytree = await connect({ url });
  const project = `t-${randomBytes(4).toString("hex")}`;
  const library = await storytree.openProject(project);
  t.after(async () => {
    try {
      await storytree.dropProject(project);
    } finally {
      await storytree.close();
    }
  });
  const story = await library.addStory({ title: "Check out" });
  const capability = await library.addCapability({ title: "1 · Checkout pages", story: story.id, proposed: false });
  const contracts = [];
  for (const title of ["1.1 · Your information page shows the form", "1.2 · Missing details show the error"]) {
    const contract = await library.addContract({ title, capability: capability.id });
    await contractHealth(library).reportHealth(contract.id, "passing", { by: "an agent" });
    contracts.push(contract.id);
  }
  return { storytree, project, library, contracts };
}

export function projectFolder(t: { after(fn: () => void): void }, repository = "acme/shop"): { folder: string; commit: string } {
  const folder = mkdtempSync(path.join(tmpdir(), "ci-health-"));
  t.after(() => removeTemp(folder));
  const git = (...args: string[]) => execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { encoding: "utf8" }).trim();
  git("init", "-q");
  mkdirSync(path.join(folder, "packages/check-out/src"), { recursive: true });
  writeFileSync(path.join(folder, "packages/check-out/src/checkout.test.js"), [
    `import { test } from "node:test";`,
    `test("1.1 your information page shows the form", () => {});`,
    `test("1.2 missing details show the error", () => {});`,
  ].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "checkout");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  return { folder, commit: git("rev-parse", "HEAD") };
}

const tap = (second: "ok" | "not ok") => [
  "2026-11-23T11:50:26.1100000Z TAP version 13",
  "2026-11-23T11:50:26.1300000Z ok 1 - 1.1 your information page shows the form",
  `2026-11-23T11:50:26.1700000Z ${second} 2 - 1.2 missing details show the error`,
].join("\n");

export const notFound = (route: string) => Object.assign(new Error(`Command failed: gh api ${route}\ngh: Not Found (HTTP 404)\n`), { stderr: "gh: Not Found (HTTP 404)\n" });

export function shopGitHub(commit: string, { wired = true, finished = true, before = async () => {}, repository = "acme/shop" }: { wired?: boolean; finished?: boolean; before?: (route: string) => Promise<void>; repository?: string } = {}): GitHub & { asked: string[]; newest: { id: number; second: "ok" | "not ok" } } {
  const asked: string[] = [];
  const newest = { id: 7, second: "ok" as "ok" | "not ok" };
  const run = () => ({ id: newest.id, workflow_id: 99, conclusion: "success", head_sha: commit, head_branch: "trunk", html_url: `https://github.com/${repository}/actions/runs/${newest.id}` });
  const finishedPushOnTrunk = (query: URLSearchParams) => finished && query.get("branch") === "trunk" && query.get("event") === "push" && query.get("status") === "completed";
  return {
    asked,
    newest,
    async json(route) {
      asked.push(route);
      await before(route);
      const [where, query = ""] = route.split("?");
      const params = new URLSearchParams(query);
      if (where === `repos/${repository}`) return { default_branch: "trunk" };
      if (where === `repos/${repository}/actions/workflows/storytree.yml/runs`) {
        if (!wired) throw notFound(route);
        return { total_count: 1, workflow_runs: finishedPushOnTrunk(params) ? [run()] : [] };
      }
      if (where === `repos/${repository}/actions/runs`) return { workflow_runs: finishedPushOnTrunk(params) ? [run()] : [] };
      if (where === `repos/${repository}/actions/runs/${newest.id}/jobs`) return { jobs: [{ id: newest.id * 10, conclusion: "success", name: "test (ubuntu-latest)" }] };
      throw new Error(`no such route: ${route}`);
    },
    async text(route) {
      asked.push(route);
      if (route === `repos/${repository}/actions/jobs/${newest.id * 10}/logs`) return tap(newest.second);
      throw new Error(`no such route: ${route}`);
    },
  };
}
