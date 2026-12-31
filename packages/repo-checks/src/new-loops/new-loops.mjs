import { execFileSync } from "node:child_process";

import { newLoopsAt } from "@storytree/code-measures/new-loops";

import { STALLED, branchIncrement, currentBranch, deadlineOf, incrementOfMergeGroup, reachTwice, stalledAnswer } from "../capability-list/capability-list.mjs";

const COMMAND = "node --import tsx packages/repo-checks/src/door/new-loops.mjs";

const notJudged = (why) => ({ code: 1, out: [], err: [`This branch was not judged for new loops: ${why}`] });

const mergeBaseOf = (root) => execFileSync("git", ["merge-base", "origin/main", "HEAD"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

async function plansOf(library, branch, queued, env) {
  const increment = queued ?? await branchIncrement(library, branch, env);
  if (increment === undefined && env.GITHUB_ACTIONS !== "true") return { unnamed: true };
  const [before, after] = await Promise.all([library.projectTree(), library.projectTree({ pendingOf: increment })]);
  return { before, after };
}

function refusalOf(loops) {
  const told = loops.flatMap(({ story, members, cut, titles }) => [
    `${story.title}: ${members.map((id) => titles[id]).sort().join(", ")} now import each other`,
    ...cut.flatMap(({ from, to, imports }) => [
      `  cut the edge ${titles[from]} → ${titles[to]}, made by:`,
      ...imports.map((one) => `    ${one.from} imports ${one.to}`),
    ]),
  ]);
  return [
    "This branch adds a loop between a story's parts that main does not have:",
    ...told,
    "Cut each edge named above. If a loop must stay, raise a question to the owner on the increment's arc and hold the work on it: no session grants an exception.",
  ].join("\n");
}

function verdictOf({ read, loops }) {
  if (loops.length > 0) return { code: 1, out: [], err: [refusalOf(loops)] };
  return { code: 0, out: [`no new loop between a story's parts: read ${read.length} ${read.length === 1 ? "story" : "stories"} this branch touches`], err: [] };
}

async function judge({ root, env, reach }) {
  const queued = env.GITHUB_ACTIONS === "true" ? incrementOfMergeGroup(env) : undefined;
  const branch = currentBranch(root, env);
  const { answer: plans, stalled } = await reachTwice(deadlineOf(env), () => reach((library) => plansOf(library, branch, queued, env), COMMAND));
  if (plans === STALLED) return stalledAnswer([]);
  const slow = stalled ? { stalled } : {};
  if (plans === undefined) return { ...notJudged("the library could not be reached"), ...slow };
  if (plans.unnamed) return { code: 0, out: [`not checked: branch ${branch} names no increment, and no claim is held on it`], err: [], ...slow };
  const read = async () => newLoopsAt({ folder: root, base: mergeBaseOf(root), before: plans.before, after: plans.after });
  return { ...await read().then(verdictOf, (error) => notJudged(error.message)), ...slow };
}

export async function checkNewLoops(options) {
  return judge(options).catch((error) => notJudged(error.message));
}
