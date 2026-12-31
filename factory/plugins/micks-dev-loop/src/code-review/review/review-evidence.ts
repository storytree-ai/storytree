import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { readTestRun, testRunKept } from "@storytree/base-dev-loop/test-runs";
import { judgeRun, proofsAt } from "@storytree/ci-health";
import type { Library } from "@storytree/library";

import { diffFiles } from "./review-returns.js";
import type { Brief, TestEvidence } from "./review-types.js";

const PLUGIN_FILE = /^(?:factory\/)?plugins\/([^/]+)\/(.+)$/;

const EVIDENCE_ADDRESS = String.raw`https://storage\.cloud\.google\.com/[a-z0-9-]+-evidence/`;
const EVIDENCE_LINK = new RegExp(String.raw`\]\((${EVIDENCE_ADDRESS}(?:[^()\r\n]|\([^()\r\n]*\))*)\)|${EVIDENCE_ADDRESS}(?:[^\s<>"\x60()[\]]|\([^\s()]*\)|\[[^\s[\]]*\])*(?<![.,;:!?'*])`, "g");

export function evidenceLinks(increment: Readonly<Record<string, unknown>>): string[] {
  const { body, outcome } = increment as { body?: string; outcome?: { note?: string } };
  return [...new Set([body, outcome?.note].flatMap((text) => [...(text ?? "").matchAll(EVIDENCE_LINK)].map(([bare, linked]) => linked ?? bare)))];
}

function checkouts(brief: Brief, root: string | undefined): { folder: string; head: string }[] {
  const own = root !== undefined && brief.mark !== undefined && diffFiles(brief.diff).length > 0 ? [{ folder: root, head: brief.mark.head }] : [];
  const factory = brief.factory?.folder !== undefined && brief.factory.mark !== undefined && diffFiles(brief.factory.diff ?? "").length > 0 ? [{ folder: brief.factory.folder, head: brief.factory.mark.head }] : [];
  const also = (brief.also ?? []).flatMap(({ folder, diff, mark }) => (mark !== undefined && diffFiles(diff).length > 0 ? [{ folder, head: mark.head }] : []));
  return [...own, ...factory, ...also];
}

export function unkeptRuns(brief: Brief, root: string | undefined): { folder: string; head: string }[] {
  return checkouts(brief, root).filter(({ folder, head }) => !testRunKept(folder, head));
}

async function judgedAt(library: Library, folder: string, head: string): Promise<TestEvidence[]> {
  if (!testRunKept(folder, head)) throw new Error(`No test run is kept for ${folder} at commit ${head.slice(0, 12)}: run \`pnpm test\` there with every change committed, then take the return again.`);
  const run = readTestRun(folder, head);
  const tree = await library.projectTree();
  const plugins = new Set(run.map(({ file }) => PLUGIN_FILE.exec(file)?.[1]));
  const rows: TestEvidence[] = [];
  for (const plugin of plugins) {
    const own = run.filter(({ file }) => PLUGIN_FILE.exec(file)?.[1] === plugin);
    const files = [...new Set(own.map(({ file }) => file))]
      .filter((file) => existsSync(join(folder, file)))
      .map((file) => ({ path: plugin === undefined ? file : `factory/plugins/${plugin}/${PLUGIN_FILE.exec(file)![2]}`, text: readFileSync(join(folder, file), "utf8") }));
    const proofs = proofsAt(tree, files).filter(({ packages }) => plugin === undefined || packages.includes(plugin));
    const { verdicts } = judgeRun(proofs, own.map(({ name, suites, status }) => ({ name, suites, status })));
    for (const [contract, { state, passed, failed, skipped, total }] of verdicts) {
      if (total > 0) rows.push({ contract, state, passed, failed, skipped, commit: head, folder });
    }
  }
  return rows;
}

export async function testEvidence(library: Library, brief: Brief, root: string | undefined): Promise<TestEvidence[]> {
  if (root === undefined && brief.mark !== undefined) throw new Error(`Give the worktree the brief of ${brief.change} was read from, where its test run is checked: \`worktree\` at the tool; \`--checkout\`, or no \`--diff\`, at the command line.`);
  const rows: TestEvidence[] = [];
  for (const { folder, head } of checkouts(brief, root)) rows.push(...await judgedAt(library, folder, head));
  return rows;
}

export function evidenceText(evidence: readonly TestEvidence[]): string[] {
  if (evidence.length === 0) return [];
  const failing = evidence.filter(({ state }) => state === "failing").map(({ contract }) => contract);
  const passing = evidence.filter(({ state }) => state === "passing").length;
  return [`Test evidence from the change's own run: ${passing} contract${passing === 1 ? "" : "s"} passing, ${failing.length} failing${failing.length === 0 ? "" : ` (${failing.join(", ")})`}.`];
}
