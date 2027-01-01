import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { removeTemp } from "@storytree/test-waits";

import { adoptRequests, forget, hand, handedOff, handOver, HOME, homeOf, main, ownerOf, readPull, watchOnce } from "./watch.mjs";
import { at, minutes, SESSION, box, pull, view, failed, red, handOff, saved, flaky } from "./testing/watch-box.mjs";

test("4.32 · a pull request whose head is not on this repository, or whose head GitHub does not say, is never handed over, adopted, landed or fixed", async (t) => {
  const options = { since: minutes(-60), now: at, graceMs: 0 };
  assert.equal(readPull(pull({ state: "MERGED", cross: true, from: "mallory/storytree" }), options).state, "foreign", "a fork's merge closes nothing");
  assert.equal(readPull(pull({ checks: [failed], cross: null }), options).state, "foreign", "no isCrossRepository: never this repository's");
  assert.equal(readPull(pull({ checks: [failed], from: null }), options).state, "foreign", "no head repository");

  const b = await box(t);
  await handOff(b);
  b.calls.length = 0;
  b.looks[41] = readPull(pull({ state: "MERGED", cross: true, from: "mallory/storytree" }), options);
  await watchOnce(b.options);
  assert.ok(!b.calls.some(([, , verb]) => verb === "close"), "the increment is not closed");
  assert.deepEqual(b.calls.map((args) => args.slice(0, 3)), [["arc", "increment", "unwait"], ["workspace", "let-go", "41"]]);
  assert.deepEqual(b.calls[0].slice(6), ["--reason", "PR #41's head is not on storytree-ai/storytree"], "its event wait's clear says why");
  assert.deepEqual(await readdir(b.dir), [], "it is no longer watched");
  assert.equal(b.fixes.length, 0);

  const lines = [];
  const handBox = (viewOf) => ({ dir: b.dir, now: b.options.now, out: (line) => lines.push(line), storytree: b.options.storytree, viewOf,
    project: async () => undefined, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 });
  b.calls.length = 0;
  assert.equal(await main(["hand", "43", "increment_three", "--session", SESSION], handBox(async (pr) => view(pr, { cross: true, owner: "mallory" }))), 1);
  assert.equal(await main(["hand", "43", "increment_three", "--session", SESSION], handBox(async (pr) => ({ ...view(pr), isCrossRepository: undefined }))), 1);
  assert.equal(await main(["hand", "43", "increment_three", "--session", SESSION], handBox(async () => { throw new Error("gh: not found"); })), 1, "GitHub not answering refuses too");
  assert.match(lines.join("\n"), /not handed over: PR #43's head is not on storytree-ai\/storytree/);
  assert.deepEqual(b.calls, [], "nothing waits on it and no claim is held for it");
  assert.deepEqual(await readdir(b.dir), []);

  const sshed = [], written = [];
  const away = { onBox: false, session: SESSION, out: (line) => lines.push(line), remote: async (args) => { sshed.push(args); return ""; }, here: async (args) => { written.push(args); return ""; } };
  assert.equal(await main(["handover", "43", "increment_three"], { ...away, ownViewOf: async (pr) => view(pr, { cross: true, owner: "mallory" }) }), 1);
  assert.deepEqual([sshed, written], [[], []], "a fork's pull request is refused before the box or the library is asked");
  const refusing = await handOver({ pr: 43, increment: "increment_three", session: SESSION, onBox: false, local: async () => {},
    remote: async () => { throw Object.assign(new Error("Command failed: ssh"), { stdout: "not handed over: PR #43's head is not on storytree-ai/storytree\n" }); },
    library: async (args) => { written.push(args); return []; } });
  assert.equal(refusing.code, 1);
  assert.deepEqual(written, [], "the box's refusal is not taken round through the library");

  const waits = `  - event  PR #44 is open and green and handed to the box's watcher through the library by session ${SESSION}, which closes this on its merge or starts a fix session on a red. — increment_four  The four, on arc_a  An arc; check back 2026-10-13\n`;
  const adopt = await box(t);
  adopt.options.storytree = async (args) => { adopt.calls.push(args); return args[1] === "waits" ? waits : ""; };
  await adoptRequests({ ...adopt.options, viewOf: async () => { throw new Error("gh: timed out"); } });
  assert.deepEqual(await readdir(adopt.dir), [], "a head GitHub cannot be asked about is not adopted");
  await adoptRequests({ ...adopt.options, viewOf: async (pr) => view(pr, { cross: true, owner: "mallory" }) });
  assert.deepEqual(await readdir(adopt.dir), [], "a fork's is refused");
  assert.deepEqual(adopt.calls.filter(([, verb]) => verb !== "waits").map((args) => args.slice(0, 3)),
    [["arc", "increment", "unwait"], ["workspace", "let-go", "44"]], "its wait and held claims are let go");
  assert.deepEqual(adopt.calls.find(([, , verb]) => verb === "unwait").slice(6), ["--reason", "PR #44 is not watched (PR #44's head is not on storytree-ai/storytree, or GitHub did not say where it is)"], "its wait's clear says why");
});

test("4.39 · a pull request handed over before the project's repository cut-over is never looked up: its number names another pull request now, so it is forgotten, its wait cleared and its claims let go; one handed over after it is watched", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  b.tick(60_000);
  const flip = new Date(at + 60_000).toISOString();
  await handOff(b, 7, "increment_two");
  b.calls.length = 0;
  const looked = [];
  b.options.look = async (pr) => { looked.push(pr); return { state: "merged", head: "h1" }; };
  b.options.cutover = async () => flip;
  await watchOnce(b.options);
  assert.deepEqual(looked, [7], "only the one handed over at or after the cut-over is looked up");
  assert.deepEqual(b.calls.filter((args) => args.includes("increment_one") || args.includes("41")), [
    ["arc", "increment", "unwait", "increment_one", "--for", "event", "--reason", "PR #41 was handed over before the repository cut-over"],
    ["workspace", "let-go", "41", "--reason", "PR #41 was handed over before the repository cut-over; released by the watcher"],
  ]);
  assert.ok(b.lines.some((line) => /PR #41: handed over before the repository cut-over/.test(line)));
  assert.deepEqual(await readdir(b.dir), [], "both hand-offs are forgotten, the old one unlooked-at");
});

test("4.40 · forget sets every pull request's record aside into a dated folder, so pull request numbers that start again match no old record; nothing is deleted", async (t) => {
  const b = await box(t);
  await handOff(b, 41, "increment_one");
  await handOff(b, 7, "increment_two");
  await writeFile(join(b.dir, "fix-41-1.log"), "kept\n");
  const lines = [];
  assert.equal(await main(["forget"], { dir: b.dir, now: () => at, out: (line) => lines.push(line) }), 0);
  assert.deepEqual(await handedOff(b.dir), [], "no hand-off is read any more");
  const aside = join(b.dir, "before-20261010T120000Z");
  assert.deepEqual((await readdir(aside)).sort(), ["41.json", "7.json"]);
  assert.equal(JSON.parse(await readFile(join(aside, "41.json"), "utf8")).increment, "increment_one");
  assert.ok((await readdir(b.dir)).includes("fix-41-1.log"), "the watcher's other files stay");
  assert.match(lines[0], /set aside 2 hand-offs \(#7, #41\)/);
  assert.deepEqual(await forget({ dir: b.dir }), { prs: [] }, "a second forget finds none");
});

test("4.50 · a hand-over finds which project its increment belongs to: another project the pool names, whose library holds it, with that project's checkout and repository", async () => {
  const website = { name: "storytree-website", checkout: "/srv/web", checks: ["pnpm test", "pnpm build"], review: "Ask a fresh-context subagent to review the diff." };
  const projects = [{ name: "storytree" }, website];
  const holds = { storytree: new Set(["increment_one"]), "/srv/web": new Set(["increment_web"]) };
  const has = async (increment, project) => holds[project?.folder ?? "storytree"].has(increment);
  const repoOf = async (folder) => folder === "/srv/web" ? "storytree-ai/storytree-website" : "storytree-ai/storytree";
  assert.deepEqual(await ownerOf({ increment: "increment_web", projects, home: "/h", has, repoOf }),
    { folder: "/srv/web", home: "/h", name: "storytree-website", repo: "storytree-ai/storytree-website", checks: website.checks, review: website.review },
    "an increment only another project's library holds belongs to that project");
  assert.equal(await ownerOf({ increment: "increment_one", projects, home: "/h", has, repoOf }), undefined, "storytree's own increment needs no routing");
  assert.equal(await ownerOf({ increment: "increment_none", projects, home: "/h", has, repoOf }), undefined, "one no project holds is storytree's, as before");
  assert.equal(await ownerOf({ increment: "increment_web", projects: [{ name: "storytree" }], home: "/h", has, repoOf }), undefined, "a pool serving storytree alone asks nothing");
  assert.equal(homeOf({ env: { STORYTREE_HOME: "/arm/.home" }, home: "/home/m" }), "/arm/.home", "its library is read under the home this process runs under");
  assert.equal(homeOf({ env: {}, home: "/home/m" }), join("/home/m", ".storytree", "0.3"), "else the machine's default");
});

test("4.49 · a hand-over of another project's increment records that project's repository and checkout, and the watcher's merge, close and fix act on them, while storytree's own act as before", async (t) => {
  const web = { folder: "/srv/web", home: "/h", name: "storytree-website", repo: "storytree-ai/storytree-website", checks: ["pnpm test", "pnpm build"], review: "Ask a fresh-context subagent to review the diff." };

  const options = { since: minutes(-60), now: at, graceMs: 0 };
  const theirs = { from: "storytree-ai/storytree-website" };
  assert.equal(readPull(pull({ state: "MERGED", ...theirs }), options).state, "foreign", "storytree's watch never lands the website's pull request");
  assert.equal(readPull(pull({ state: "MERGED", ...theirs }), { ...options, home: web.repo }).state, "merged", "the website's watch lands it");
  assert.equal(readPull(pull({ state: "MERGED" }), { ...options, home: web.repo }).state, "foreign", "and never storytree's");

  const b = await box(t);
  const where = [], viewed = [];
  b.options.storytree = async (args, project) => { b.calls.push(args); where.push(project); return ""; };
  const lines = [];
  const handBox = { dir: b.dir, now: b.options.now, out: (line) => lines.push(line), storytree: b.options.storytree,
    viewOf: async (pr, repo) => { viewed.push(repo); return { ...view(pr), headRefOid: "7".repeat(40), headRepository: { name: repo.split("/")[1] } }; },
    ownerOf: async (increment) => increment === "increment_web" ? web : undefined,
    project: async () => undefined, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 };
  assert.equal(await main(["hand", "7", "increment_web", "--session", SESSION], handBox), 0, lines.join("\n"));
  assert.deepEqual(viewed, ["storytree-ai/storytree-website"], "its head is asked of its own repository");
  assert.deepEqual((await saved(b, 7)).project, web, "the hand-off records its project and repository");
  assert.deepEqual(b.calls[0], ["health", "contracts", "increment_web", "--commit", "7".repeat(40)], "its final health preflight uses the website pull request's head");
  assert.deepEqual(b.calls.map((args, i) => [args.slice(0, 3), where[i]]), [[["health", "contracts", "increment_web"], web], [["arc", "increment", "wait"], web], [["workspace", "hold", "7"], web]],
    "its health preflight, wait and held claims are written in its own library");
  assert.equal(await main(["hand", "8", "increment_web", "--session", SESSION], { ...handBox, viewOf: async (pr) => view(pr) }), 1,
    "a pull request whose head is on storytree's repository is no website hand-over");
  assert.match(lines.at(-1), /not on storytree-ai\/storytree-website/);

  b.calls.length = 0; where.length = 0;
  const looked = [];
  b.options.look = async (pr, record) => { looked.push(record.project?.repo); return b.looks[pr]; };
  b.looks[7] = { ...red, head: "w1" };
  await watchOnce(b.options);
  assert.deepEqual(looked, ["storytree-ai/storytree-website"], "it is looked up on its own repository");
  const [fix] = b.fixes;
  assert.deepEqual(fix.project, web, "its fix session starts in its project's checkout");
  assert.match(fix.brief, /Work from \/srv\/web/);
  assert.match(fix.brief, /`pnpm test`, `pnpm build`/, "with its project's checks, not storytree's gate");
  assert.doesNotMatch(fix.brief, /pnpm gate|pnpm storytree/);
  assert.match(fix.brief, /node \/srv\/shop\/packages\/agent-pool\/src\/watch\.mjs hand 7 increment_web/, "handed back through storytree's checkout");
  assert.deepEqual(where, where.map(() => web), "its red and its cleared wait are its own library's");

  b.calls.length = 0; where.length = 0;
  b.live.clear();
  b.looks[7] = { state: "merged", head: "w2" };
  await watchOnce(b.options);
  assert.deepEqual(b.calls.map((args, i) => [args.slice(0, 3), where[i]]), [
    [["arc", "increment", "unwait"], web], [["arc", "increment", "close"], web], [["workspace", "let-go", "7"], web]],
    "its merge closes the increment and lets go of its claims in its own library");
  assert.ok(!(await readdir(b.dir)).includes("7.json"), "and it is forgotten");
});

test("4.49 · another project's hand-off is handed over on its repository, and its review, retries, refusals, give-up and cut-over all act in its own library and checkout", async (t) => {
  const web = { folder: "/srv/web", home: "/h", name: "storytree-website", repo: "storytree-ai/storytree-website", checks: ["pnpm test"] };
  const setUp = async (board = "") => {
    const b = await box(t, { board });
    const where = [];
    b.options.storytree = async (args, project) => { b.calls.push(args); where.push(project); return args[0] === "noticeboard" ? board : ""; };
    await hand({ ...b.options, pr: 7, increment: "increment_web", session: SESSION, branch: "claude/web", project: web, startWatcher: async () => {} });
    b.calls.length = 0; where.length = 0;
    const steps = () => b.calls.map((args, i) => [args.slice(0, 3).join(" "), where[i]?.folder ?? "storytree"]);
    return { b, where, steps };
  };
  const rewrite = async (b, change) => writeFile(join(b.dir, "7.json"), JSON.stringify({ ...(await saved(b, 7)), ...change }));

  const asked = [], over = (await setUp()).b;
  const theirs = async (pr, on) => { asked.push(on); return { ...view(pr), headRepository: { name: on.split("/")[1] } }; };
  const code = await main(["handover", "8", "increment_web"], { onBox: true, session: SESSION, out: () => {}, ownerOf: async () => web, ownViewOf: theirs, viewOf: theirs,
    dir: over.dir, project: async () => undefined, storytree: async () => "", pidFile: join(over.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1 });
  assert.equal(code, 0);
  assert.deepEqual(asked, ["storytree-ai/storytree-website", "storytree-ai/storytree-website"], "its head is asked of its own repository, before and on the box");
  assert.deepEqual((await saved(over, 8)).project, web, "and the box records it as the website's");

  let s = await setUp();
  await rewrite(s.b, { fixes: [{ at: minutes(-30), head: "a" }, { at: minutes(-20), head: "b" }] });
  s.b.looks[7] = { ...red, head: "c" };
  await watchOnce(s.b.options);
  const [review] = s.b.reviews;
  assert.deepEqual(review.project, web);
  assert.match(review.brief, /Work from \/srv\/web\./);
  assert.match(review.brief, /`node \/srv\/shop\/packages\/agent-pool\/src\/watch\.mjs verdict 7 flake/);
  assert.match(review.brief, /`storytree question new --arc <arc>/);
  assert.doesNotMatch(review.brief, /arc_1a42179de853|pnpm storytree/, "a test elsewhere is parked on its own arc, not storytree's flakes arc");

  s = await setUp();
  const refreshed = [], behind = [];
  s.b.options.refresh = async (pr, head, on) => { refreshed.push(on); };
  s.b.options.behind = async (head, on) => { behind.push(on); return { count: 0, subjects: [] }; };
  s.b.looks[7] = flaky();
  await watchOnce(s.b.options);
  s.b.looks[7] = { ...red, head: "h9" };
  await watchOnce(s.b.options);
  assert.deepEqual([refreshed, behind], [["storytree-ai/storytree-website"], ["storytree-ai/storytree-website"]]);

  s = await setUp(`  - increment increment_web  other-session  fixing it\n`);
  await rewrite(s.b, { fixes: [{ at: minutes(-30), head: "a", refused: true, refusedAt: minutes(-30), holder: "other-session" }] });
  s.b.looks[7] = { ...red, head: "b" };
  await watchOnce(s.b.options);
  assert.equal(s.b.fixes.length, 0, "the holder still holds it");
  assert.deepEqual(s.steps(), [["noticeboard", "/srv/web"]]);

  s = await setUp();
  s.b.tick(4 * 86_400_000);
  s.b.looks[7] = { state: "pending", head: "h1" };
  await watchOnce(s.b.options);
  assert.deepEqual(s.steps(), [["library read increment_web", "/srv/web"], ["arc increment edit", "/srv/web"], ["arc increment unwait", "/srv/web"], ["workspace let-go 7", "/srv/web"]]);

  s = await setUp();
  s.b.options.cutover = async (project) => project?.folder === "/srv/web" ? minutes(60) : undefined;
  await watchOnce(s.b.options);
  assert.deepEqual(s.steps(), [["arc increment unwait", "/srv/web"], ["workspace let-go 7", "/srv/web"]]);

  s = await setUp();
  await rewrite(s.b, { closed: true });
  s.b.looks[7] = { ...red, head: "h2" };
  await watchOnce(s.b.options);
  assert.equal(s.b.fixes.length, 1);
  assert.deepEqual(s.steps(), [["workspace red 7", "/srv/web"]], "no unwait for a closed increment");
});

test("4.51 · a hand-over never takes another repository's pull request number as its increment's: a pull request that is not open, or one named on a repository other than its increment's library's, is refused", async (t) => {
  const web = { folder: "/srv/web", home: "/h", name: "storytree-website", repo: "storytree-ai/storytree-website" };
  const WEB = "storytree-ai/storytree-website";
  const opened = async (pr, asked = HOME) => ({ ...view(pr), state: "OPEN", headRepository: { name: asked.split("/")[1] } });
  const lines = [], sshed = [], written = [], asked = [];
  const away = (more = {}) => ({ onBox: false, session: SESSION, out: (line) => lines.push(line), ownerOf: async () => undefined, holds: async () => true,
    remote: async (args) => { sshed.push(args); return ""; }, here: async (args) => { written.push(args); return ""; },
    ownViewOf: async (pr, repo) => { asked.push(repo); return opened(pr, repo); }, ...more });

  assert.equal(await main(["handover", "5", "increment_site"], away({ ownViewOf: async (pr) => ({ ...view(pr), state: "MERGED" }) })), 1);
  assert.match(lines.at(-1), /not handed over: PR #5 on storytree-ai\/storytree is merged, not open/);
  assert.match(lines.at(-1), /--repo/, "the refusal says how to name another repository");
  assert.deepEqual([sshed, written], [[], []], "neither the box nor the library is asked");

  assert.equal(await main(["handover", "5", "increment_site", "--repo", WEB], away()), 1);
  assert.match(lines.at(-1), /not handed over: increment_site is in storytree's library, whose pull requests are on storytree-ai\/storytree, and PR #5 is on storytree-ai\/storytree-website/);
  assert.deepEqual([sshed, written, asked], [[], [], []]);

  assert.equal(await main(["handover", "8", "increment_web", "--repo", WEB], away({ ownerOf: async () => web })), 0, lines.join("\n"));
  assert.deepEqual(asked, [WEB]);
  assert.deepEqual(sshed.at(-1), ["hand", "8", "increment_web", "--session", SESSION, "--repo", WEB]);
  assert.equal(await main(["handover", "9", "increment_web", "--repo", WEB], away({ holds: async () => false })), 0, lines.join("\n"));
  assert.deepEqual([asked.at(-1), sshed.at(-1).slice(-2)], [WEB, ["--repo", WEB]]);
  const home = await mkdtemp(join(tmpdir(), "lane-watch-holds-"));
  t.after(() => removeTemp(home));
  await writeFile(join(home, "agent-pool.json"), JSON.stringify({ lanes: join(home, "lanes") }));
  const read = [];
  const reading = (found) => ({ home, env: { AGENT_POOL_CONFIG: join(home, "agent-pool.json") }, onBox: false, session: SESSION, out: (line) => lines.push(line),
    remote: async (args) => { sshed.push(args); return ""; }, ownViewOf: async (pr, repo) => opened(pr, repo),
    exec: async (command, args) => { read.push(args); if (found) return { stdout: "The site\n" }; throw new Error("no increment_site"); } });
  assert.equal(await main(["handover", "5", "increment_site", "--repo", WEB], reading(true)), 1);
  assert.match(lines.at(-1), /not handed over: increment_site is in storytree's library/);
  assert.ok(read.some((args) => args.join(" ").includes("library read increment_site")), "it asked storytree's library");
  assert.equal(await main(["handover", "5", "increment_site", "--repo", WEB], reading(false)), 0, lines.join("\n"));

  const b = await box(t);
  const handBox = (more) => ({ dir: b.dir, now: b.options.now, out: (line) => lines.push(line), storytree: b.options.storytree, viewOf: opened,
    ownerOf: async () => undefined, project: async () => undefined, pidFile: join(b.dir, "pid"), argsOf: async () => "", startWatcher: async () => 1, ...more });
  b.calls.length = 0;
  assert.equal(await main(["hand", "5", "increment_site", "--session", SESSION, "--repo", WEB], handBox()), 1);
  assert.match(lines.at(-1), /not handed over: increment_site is in storytree's library/);
  assert.equal(await main(["hand", "5", "increment_site", "--session", SESSION], handBox({ viewOf: async (pr) => ({ ...view(pr), state: "CLOSED" }) })), 1);
  assert.match(lines.at(-1), /PR #5 on storytree-ai\/storytree is closed, not open/);
  assert.deepEqual([b.calls, await readdir(b.dir)], [[], []]);
  assert.equal(await main(["hand", "8", "increment_web", "--session", SESSION, "--repo", WEB], handBox({ ownerOf: async () => web })), 0, lines.join("\n"));

  const waits = `  - event  PR #5 is open and green and handed to the box's watcher through the library by session ${SESSION}, which closes this on its merge or starts a fix session on a red. — increment_site  The site, on arc_a  An arc; check back 2026-10-13\n`;
  const adopt = await box(t);
  adopt.options.storytree = async (args) => { adopt.calls.push(args); return args[1] === "waits" ? waits : ""; };
  await adoptRequests({ ...adopt.options, viewOf: async (pr) => ({ ...view(pr), state: "MERGED" }) });
  assert.deepEqual(await readdir(adopt.dir), [], "a merged pull request is not watched");
  assert.deepEqual(adopt.calls.filter(([, verb]) => verb !== "waits").map((args) => args.slice(0, 3)), [["arc", "increment", "unwait"], ["workspace", "let-go", "5"]]);
});

test("4.58 · a record write that cannot complete leaves the old record whole, so the restarted watcher still watches its hand-off", async (t) => {
  const b = await box(t);
  await handOff(b);
  const before = await readFile(join(b.dir, "41.json"), "utf8");
  await mkdir(join(b.dir, "41.json.tmp"));
  b.looks[41] = red;
  await assert.rejects(watchOnce(b.options));
  assert.equal(await readFile(join(b.dir, "41.json"), "utf8"), before, "the old record is left whole");
  assert.equal(b.fixes.length, 0, "nothing starts on a start it could not write down");
});
