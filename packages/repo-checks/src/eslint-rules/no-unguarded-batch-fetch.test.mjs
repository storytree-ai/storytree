// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["no-unguarded-batch-fetch"];
const RULE = "storytree/no-unguarded-batch-fetch";
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const shaped = (messageId, data = {}) => new RegExp(`^${rule.meta.messages[messageId].split(/\{\{\s*(\w+)\s*\}\}/).map((part, at) => at % 2 === 0 ? escaped(part) : data[part] === undefined ? "[\\s\\S]+?" : escaped(String(data[part]))).join("")}$`);
const lint = ({ valid, invalid }, extension = "mjs") => {
  const cases = [...valid.map((entry) => ({ errors: [], ...(typeof entry === "string" ? { code: entry } : entry) })), ...invalid];
  const results = oxlint.ruleHits(cases.map(({ code, filename = `packages/x/src/case.${extension}` }) => ({ file: filename, text: code })));
  assert.equal(results.length, cases.length);
  results.forEach((all, index) => {
    const { code, errors } = cases[index];
    const hits = all.filter(({ rule: id }) => id === RULE);
    assert.deepEqual(hits.map(({ line }) => line), errors.map(({ line }) => line), `case ${index}: ${code}`);
    hits.forEach((hit, at) => {
      const { messageId, data, message } = errors[at];
      assert.match(hit.message, message ?? shaped(messageId, data), `case ${index}: ${code}`);
    });
  });
};
const code = (...lines) => lines.join("\n").replaceAll("#", "$").replaceAll("'", "`");
const refused = (line, ...lines) => ({ code: code(...lines), errors: [{ messageId: "unguarded", line }] });

const VALID = [
  code(
    "export const read = (github: GitHub, repository: string, jobs: { id: number }[]) => Promise.all(jobs.map(async (job) => {",
    "  try {",
    "    const log = await github.text('repos/#{repository}/actions/jobs/#{job.id}/logs');",
    "    return { log };",
    "  } catch (error) {",
    "    if (/HTTP 404/.test(String(error))) return { log: \"\" };",
    "    throw error;",
    "  }",
    "}));",
  ),
  code(
    "export const read = (github: GitHub, api: string, jobs: { id: number }[]) => Promise.all(jobs.map(async (job) => ({",
    "  log: await github.text('#{api}/actions/jobs/#{job.id}/logs').catch(() => \"\"),",
    "})));",
  ),
  code(
    "export async function titles(github: GitHub, repository: string, prs: number[]) {",
    "  const titles: string[] = [];",
    "  for (const pr of prs) {",
    "    try {",
    "      const { title } = (await github.json('repos/#{repository}/pulls/#{pr}')) as { title: string };",
    "      titles.push(title);",
    "    } catch (error) {",
    "      if (!/HTTP 404/.test(String(error))) throw error;",
    "    }",
    "  }",
    "  return titles;",
    "}",
  ),
  code(
    "export async function filesOf(github: GitHub, api: string, n: number) {",
    "  const files: string[] = [];",
    "  for (let page = 1; ; page++) {",
    "    const batch = (await github.json('#{api}/pulls/#{n}/files?per_page=100&page=#{page}')) as { filename: string }[];",
    "    files.push(...batch.map((file) => file.filename));",
    "    if (batch.length < 100) return files;",
    "  }",
    "}",
  ),
  code(
    "export const open = (github: GitHub, repositories: string[]) => Promise.all(repositories.map(async (repository) => ({",
    "  pulls: await github.json('repos/#{repository}/pulls?state=open'),",
    "})));",
  ),
  code(
    "async function jobLog(github: GitHub, api: string, id: number) {",
    "  try {",
    "    return await github.text('#{api}/actions/jobs/#{id}/logs');",
    "  } catch {",
    "    return \"\";",
    "  }",
    "}",
    "export const read = (github: GitHub, api: string, jobs: { id: number }[]) => Promise.all(jobs.map(async (job) => ({ log: await jobLog(github, api, job.id) })));",
  ),
  code(
    "export const read = (github: GitHub, api: string, runs: { id: number }[]) => Promise.all(runs.map(async (one) => {",
    "  const { jobs } = await github.json('#{api}/actions/runs/#{one.id}/jobs');",
    "  return jobs;",
    "}));",
  ),
];

const INVALID = [
  refused(3,
    "export async function jobResults(github: GitHub, repository: string, jobs: { id: number }[]) {",
    "  return Promise.all(jobs.map(async (job) => {",
    "    const log = await github.text('repos/#{repository}/actions/jobs/#{job.id}/logs');",
    "    return { log };",
    "  }));",
    "}",
  ),
  refused(3,
    "export const facts = async (github: GitHub, api: string, listedJobs: { id: number; name: string; conclusion: string | null }[]) => Promise.all(listedJobs.map(async (job) => ({",
    "  name: job.name,",
    "  log: job.conclusion === \"failure\" || job.conclusion === \"timed_out\" ? await github.text('#{api}/actions/jobs/#{job.id}/logs') : \"\",",
    "})));",
  ),
  refused(6,
    "const jobLogs = new Map();",
    "async function jobLog(repo: string, id: number, api: string) {",
    "  if (!jobLogs.has(id)) jobLogs.set(id, (await run(\"gh\", [\"api\", '#{api}/actions/jobs/#{id}/logs'], { cwd: repo, maxBuffer: 64 * 1024 * 1024 })).stdout);",
    "  return jobLogs.get(id);",
    "}",
    "export const read = (repo: string, jobs: { id: number }[], api: string) => Promise.all(jobs.map(async (job) => ({ ...job, log: redJob(job) ? await jobLog(repo, job.id, api) : \"\" })));",
  ),
  refused(5,
    "const logOf = async (github: GitHub, api: string, id: number) => {",
    "  const text = await github.text('#{api}/actions/jobs/#{id}/logs');",
    "  return text;",
    "};",
    "export const read = (github: GitHub, api: string, jobs: { id: number }[]) => Promise.all(jobs.map(async (job) => ({ log: await logOf(github, api, job.id) })));",
  ),
  refused(2,
    "export const artifacts = (github: GitHub, api: string, runs: { id: number }[]) => Promise.all(runs.map(async (one) => ({",
    "  artifacts: await github.json('#{api}/actions/runs/#{one.id}/artifacts'),",
    "})));",
  ),
  refused(7,
    "export const read = (github: GitHub, api: string, jobs: { id: number }[]) => Promise.all(jobs.map(async (job) => {",
    "  try {",
    "    check(job);",
    "  } catch {",
    "    return { log: \"\" };",
    "  }",
    "  const log = await github.text('#{api}/actions/jobs/#{job.id}/logs');",
    "  return { log };",
    "}));",
  ),
  refused(3,
    "export async function read(github: GitHub, api: string, jobs: { id: number }[]) {",
    "  const logs: string[] = [];",
    "  for (const job of jobs) logs.push(await github.text('#{api}/actions/jobs/#{job.id}/logs'));",
    "  return logs;",
    "}",
  ),
  refused(6,
    "export async function unjudgedPulls(patterns: readonly SchemaRecord<\"escape\">[], github: GitHub, repository: string): Promise<UnjudgedPull[]> {",
    "  const pulls: UnjudgedPull[] = [];",
    "  for (const { id, fields } of patterns) {",
    "    const pr = fields.instance.pr;",
    "    if (fields.generalises !== undefined || pr === undefined) continue;",
    "    const { title, changed_files: changedFiles } = (await github.json('repos/#{repository}/pulls/#{pr}')) as { title: string; changed_files: number };",
    "    pulls.push({ pattern: id, pr, title, changedFiles });",
    "  }",
    "  return pulls;",
    "}",
  ),
  refused(2,
    "export const titles = (github: GitHub, repository: string, prs: number[]) => Promise.all(prs.map(async (pr) => {",
    "  const { title } = (await github.json('repos/#{repository}/pulls/#{pr}')) as { title: string };",
    "  return title;",
    "}));",
  ),
  refused(4,
    "export async function changed(github: GitHub, api: string, prs: number[]) {",
    "  const files: unknown[] = [];",
    "  for (const pr of prs) {",
    "    files.push(await github.json('#{api}/pulls/#{pr}/files'));",
    "  }",
    "  return files;",
    "}",
  ),
  refused(5,
    "export async function titles(github: GitHub, repository: string, prs: number[]) {",
    "  const titles: string[] = [];",
    "  try {",
    "    for (const pr of prs) {",
    "      const { title } = (await github.json('repos/#{repository}/pulls/#{pr}')) as { title: string };",
    "      titles.push(title);",
    "    }",
    "  } catch {",
    "    return titles;",
    "  }",
    "  return titles;",
    "}",
  ),
  refused(7,
    "async function pullOf(github: GitHub, repository: string, pr: number) {",
    "  return (await github.json('repos/#{repository}/pulls/#{pr}')) as { title: string };",
    "}",
    "export async function titles(github: GitHub, repository: string, prs: number[]) {",
    "  const titles: string[] = [];",
    "  for (const pr of prs) {",
    "    titles.push((await pullOf(github, repository, pr)).title);",
    "  }",
    "  return titles;",
    "}",
  ),
  refused(5,
    "export async function titles(github: GitHub, repositories: { name: string; prs: number[] }[]) {",
    "  const titles: string[] = [];",
    "  for (const { name, prs } of repositories) {",
    "    for (const pr of prs) {",
    "      const { title } = (await github.json('repos/#{name}/pulls/#{pr}')) as { title: string };",
    "      titles.push(title);",
    "    }",
    "  }",
    "  return titles;",
    "}",
  ),
];

test("8.24 · storytree/no-unguarded-batch-fetch refuses an await of a job-log, artifacts or single pull request (pulls/<n> or a subroute) fetch that no try around it or .catch on it handles, inside Promise.all(list.map(async ...)) or the body of a for-of loop, called directly (read-ci's and harvest's pre-fix shapes, an artifacts list, drill_be1101ed1ad4's unjudgedPulls plant) or through a same-file function or const arrow whose own body awaits one unguarded (watch.mjs's jobLog), a try in the callback that does not enclose the await, and a try around the whole for-of loop, reported once when that loop is nested in another for-of; its message names escape_9d756d18be61; a try/catch around it, a .catch on it, a try inside the for-of body, a helper that catches, a runs/<id>/jobs fetch, a pulls?state=open list and a counted for (let page ...) paging loop over pulls/<n>/files pass", () => {
  assert.match(rule?.meta?.messages?.unguarded ?? "", /escape_9d756d18be61/);

  lint({ valid: VALID, invalid: INVALID }, "ts");
});
