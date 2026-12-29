import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { removeTemp } from "@storytree/test-waits";

import { hand, readPull, watchOnce } from "../watch.mjs";

export const at = Date.parse("2026-10-10T12:00:00Z");
export const minutes = (n) => new Date(at + n * 60_000).toISOString();
export const SESSION = "aaaa-session";

export async function box(t, { looks = {}, board = "" } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "lane-watch-"));
  t.after(() => removeTemp(dir));
  const calls = [], fixes = [], reviews = [], lines = [], live = new Set();
  let clock = at, room = true;
  const options = {
    dir, limit: 2, say: (line) => lines.push(line), now: () => clock, folders: { checkout: "/srv/shop", lanes: "/srv/lanes" },
    cutover: async () => undefined,
    look: async (pr) => looks[pr],
    stateOf: async () => "OPEN",
    disposition: async () => undefined,
    behind: async () => undefined,
    storytree: async (args) => { calls.push(args); return args[0] === "noticeboard" ? board : ""; },
    viewOf: async (pr) => view(pr),
    alive: async (pid) => live.has(pid),
    room: async () => room,
    startFix: async (fix) => { fixes.push(fix); const pid = 1000 + fixes.length; live.add(pid); return { pid, log: `/lanes/fix-${fix.pr}-${fix.n}.log` }; },
    startReview: async (review) => { reviews.push(review); const pid = 2000 + reviews.length; live.add(pid); return { pid, log: `/lanes/review-${review.pr}-${review.n}.log` }; },
    startedAs: async ({ name }) => {
      const [, kind, pr, n] = /^(fix|review)-(\d+)-(\d+)$/.exec(name).map((part, i) => (i > 1 ? Number(part) : part));
      const [list, first] = kind === "review" ? [reviews, 2000] : [fixes, 1000];
      const i = list.findIndex((one) => one.pr === pr && one.n === n);
      if (i < 0) return undefined;
      return { ...(live.has(first + i + 1) ? { pid: first + i + 1 } : {}), log: `/lanes/${kind}-${pr}-${n}.log` };
    },
  };
  return { dir, calls, fixes, reviews, lines, live, looks, options, tick: (ms) => { clock += ms; }, noRoom: () => { room = false; } };
}

export const pull = ({ state = "OPEN", head = "h1", checks = [], removed = [], queued = false, mergeable = "MERGEABLE", draft = false, labels = [], cross = false, from = "storytree-ai/storytree" } = {}) => ({
  id: "PR_41", state, headRefOid: head, mergeable, ...(cross === null ? {} : { isCrossRepository: cross }), headRepository: from === null ? null : { nameWithOwner: from }, isDraft: draft, labels: { nodes: labels.map((name) => ({ name })) }, mergeQueueEntry: queued ? { state: "QUEUED" } : null,
  commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: checks } } } }] },
  timelineItems: { nodes: removed },
});
export const view = (pr, { cross = false, owner = "storytree-ai" } = {}) => ({ headRefName: `claude/pr-${pr}`, isCrossRepository: cross, headRepository: { name: "storytree" }, headRepositoryOwner: { login: owner } });
export const failed = { __typename: "CheckRun", name: "verify on Windows", status: "COMPLETED", conclusion: "FAILURE", detailsUrl: "https://ci/run/9" };
export const passed = { __typename: "CheckRun", name: "verify", status: "COMPLETED", conclusion: "SUCCESS", detailsUrl: "https://ci/run/8" };
export const red = { state: "red", head: "h1", why: "verify on Windows failed", logs: ["https://ci/run/9"], checks: ["verify on Windows"] };
export const handOff = (b, pr = 41, increment = "increment_one") => hand({ ...b.options, pr, increment, session: SESSION, startWatcher: async () => {} });
export const saved = async (b, pr = 41) => JSON.parse(await readFile(join(b.dir, `${pr}.json`), "utf8"));

export const conflictOn = (head, checks = [passed]) => readPull(pull({ head, checks, mergeable: "CONFLICTING" }), { since: minutes(-60), now: at, graceMs: 0 });

export const logged = (...lines) => lines.map((line) => `2026-10-24T01:41:17.7416938Z ${line}`).join("\n");
export const job = (name, log, conclusion = "failure") => ({ name, conclusion, steps: 9, log });
export const ci = (jobs, id = 5, attempt = 1) => ({ id, attempt, repo: "storytree-ai/storytree", jobs });
export const flaky = ({ head = "h1", tests = ["4.17 · a browser draws"], units = ["packages/forest-world"], run = 5, attempt = 1, outside = true } = {}) => ({ ...red, head,
  failures: { outside, units, tests, runs: [{ id: run, attempt, repo: "storytree-ai/storytree" }], key: `${run}:${attempt}` } });

export const verifiedAt = (minute, extra = {}) => ({ ...passed, completedAt: minutes(minute), ...extra });
export const ejectedAt = (minute, reason = "failed_checks") => ({ createdAt: minutes(minute), reason });
export async function queueBox(t) {
  const b = await box(t);
  const queue = { ...b, enqueued: [], tried: [], refuse: false, shows: pull() };
  b.options.look = async (pr, record) => readPull(queue.shows, { since: record.fixes.at(-1)?.at ?? record.handedAt, now: b.options.now(), graceMs: 10 * 60_000 });
  b.options.enqueue = async (id, head) => {
    queue.tried.push(head);
    if (queue.refuse) throw new Error("not mergeable yet");
    queue.enqueued.push([id, head]);
  };
  queue.look = async (after = 0) => { b.tick(after * 60_000); await watchOnce(b.options); };
  await handOff(b);
  b.calls.length = 0;
  return queue;
}
