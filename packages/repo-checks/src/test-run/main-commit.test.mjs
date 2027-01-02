import assert from "node:assert/strict";
import { test } from "node:test";

import { chooseRecording } from "./main-commit.mjs";

const repo = { owner: "storytree-ai", repo: "storytree03" };
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

const pushRun = (id, sha, conclusion = "success") => ({ id, run_attempt: 1, head_sha: sha, conclusion, event: "push", head_branch: "main", html_url: `https://github.com/storytree-ai/storytree03/actions/runs/${id}` });
const queueRun = (id, sha, conclusion = "success") => ({ id, run_attempt: 2, head_sha: sha, conclusion, event: "merge_group", head_branch: `gh-readonly-queue/main/pr-${id}-${"0".repeat(40)}`, html_url: `https://github.com/storytree-ai/storytree03/actions/runs/${id}` });
const prRun = (id, sha) => ({ id, run_attempt: 1, head_sha: sha, conclusion: "success", event: "pull_request", head_branch: "claude/some-branch", html_url: `https://github.com/storytree-ai/storytree03/actions/runs/${id}` });
function github(runs, status = "behind") {
  return {
    rest: {
      actions: {
        listWorkflowRuns: async ({ workflow_id, head_sha, branch, event, status: wanted }) => ({
          data: {
            workflow_runs: runs.filter((run) => workflow_id === "ci.yml" && (head_sha === undefined || run.head_sha === head_sha) && (branch === undefined || run.head_branch === branch) &&
              (event === undefined || run.event === event) && (wanted === undefined || run.conclusion === wanted)),
          },
        }),
      },
      repos: { compareCommitsWithBasehead: async () => ({ data: { status } }) },
    },
  };
}

test("7.3 · main moved on and the commit's push run was cancelled: its own commit is recorded, crediting the merge queue's passing run of that exact commit", async () => {
  const cancelled = pushRun(11, A, "cancelled");
  const choice = await chooseRecording({ github: github([cancelled, queueRun(10, A), pushRun(5, C)]), repo, own: A, mainHead: B, triggering: cancelled });
  assert.equal(choice.sha, A);
  assert.equal(choice.run?.id, 10);
  assert.equal(choice.run?.run_attempt, 2);
});

test("7.3 · at main's head, a cancelled push run is not evidence: the queue's passing run of the same commit is credited instead", async () => {
  const cancelled = pushRun(11, A, "cancelled");
  const choice = await chooseRecording({ github: github([cancelled, queueRun(10, A)]), repo, own: A, mainHead: A, triggering: cancelled });
  assert.equal(choice.sha, A);
  assert.equal(choice.run?.id, 10);
});

test("7.3 · a passing push run of the commit is credited as before", async () => {
  const passed = pushRun(11, A);
  const choice = await chooseRecording({ github: github([passed]), repo, own: A, mainHead: A, triggering: passed });
  assert.deepEqual([choice.sha, choice.run?.id], [A, 11]);
});

test("7.3 · a pull request's run, a failed queue run or another commit's run never counts: with main moved on and nothing newer passing, nothing is recorded", async () => {
  const cancelled = pushRun(11, A, "cancelled");
  const runs = [cancelled, prRun(12, A), queueRun(13, A, "failure"), queueRun(14, C), pushRun(5, C)];
  const choice = await chooseRecording({ github: github(runs, "behind"), repo, own: A, mainHead: B, triggering: cancelled });
  assert.equal(choice.sha, undefined);
  assert.match(choice.notices.join("\n"), /records nothing/);
});

test("7.3 · at main's head with no passing run of its commit, it is still recorded, with no Windows credit", async () => {
  const cancelled = pushRun(11, A, "cancelled");
  const choice = await chooseRecording({ github: github([cancelled, prRun(12, A)]), repo, own: A, mainHead: A, triggering: cancelled });
  assert.deepEqual(choice, { sha: A, run: undefined, notices: [`No passing CI evidence for ${A}; Windows-only contracts receive no credit.`] });
});

test("7.3 · main moved on with no evidence at the commit: main's newest passing push run at or after it is recorded, as before", async () => {
  const cancelled = pushRun(11, A, "cancelled");
  const choice = await chooseRecording({ github: github([cancelled, pushRun(20, B)], "ahead"), repo, own: A, mainHead: C, triggering: cancelled });
  assert.deepEqual([choice.sha, choice.run?.id], [B, 20]);
});

test("7.3 · a push run that passed on the merge queue's verdict carries no evidence: the queue's passing run of that commit is credited", async () => {
  const reused = pushRun(11, A);
  const choice = await chooseRecording({ github: github([reused, queueRun(10, A)]), repo, own: A, mainHead: A, triggering: reused });
  assert.deepEqual([choice.sha, choice.run?.id, choice.run?.run_attempt], [A, 10, 2]);
});

test("7.3 · main moved on with no evidence at the commit: the newest passing main commit is credited with its queue run when one passed", async () => {
  const cancelled = pushRun(11, A, "cancelled");
  const choice = await chooseRecording({ github: github([cancelled, pushRun(20, B), queueRun(19, B)], "ahead"), repo, own: A, mainHead: C, triggering: cancelled });
  assert.deepEqual([choice.sha, choice.run?.id], [B, 19]);
});

test("7.3 · a merge's recording is its commit and CI's passing run of it, with nothing else to say, and asks GitHub about no workflow but CI", async () => {
  const passed = pushRun(11, A);
  const moved = pushRun(12, A, "cancelled");
  for (const [runs, mainHead, triggering, want] of [
    [[passed], A, passed, { sha: A, run: passed, notices: [] }],
    [[moved, queueRun(10, A)], B, moved, { sha: A, run: queueRun(10, A), notices: [] }],
  ]) {
    const fake = github(runs);
    const listRuns = fake.rest.actions.listWorkflowRuns;
    const asked = new Set();
    fake.rest.actions.listWorkflowRuns = async (query) => { asked.add(query.workflow_id); return listRuns(query); };
    assert.deepEqual(await chooseRecording({ github: fake, repo, own: A, mainHead, triggering }), want);
    assert.deepEqual([...asked], ["ci.yml"]);
  }
});

test("7.3 · a CI evidence lookup that fails still records the commit with the passing run that started this, and says so", async () => {
  const passed = pushRun(11, A);
  const fake = github([passed]);
  fake.rest.actions.listWorkflowRuns = async () => { throw new Error("API rate limit exceeded"); };
  const choice = await chooseRecording({ github: fake, repo, own: A, mainHead: A, triggering: passed });
  assert.deepEqual(choice, { sha: A, run: passed, notices: [`Could not look for CI evidence at ${A}: API rate limit exceeded`] });
});
