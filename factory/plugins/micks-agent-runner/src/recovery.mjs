import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { renameIntoPlaceSync } from "@storytree/file-replacement";

import { LANE_FAILURES, POOL_SESSION } from "./feed.mjs";
import { kimiKeyQuestion } from "./kimi.mjs";
import { LOCAL_RUNNER } from "./pool-config.mjs";


const TOKEN_QUESTION = "lane-token.question";
export const TOKEN_ARC = "arc_cae8dffd9fe7";

export async function askForToken({ lanesDir, increment, storytree, dated, kimi = false }) {
  const file = join(lanesDir, TOKEN_QUESTION);
  const asked = await readFile(file, "utf8").catch(() => null);
  if (asked !== null) {
    const id = asked.trim();
    if (!id && await stat(file).then((found) => Date.now() - found.mtimeMs < 10 * 60_000, () => true)) return;
    const open = id && await storytree(["question", "show", id]).then((text) => !/, (settled|retired)\b/.test(text.split("\n")[1] ?? ""), () => true);
    if (open) { dated(`no lane token: the owner was asked in ${id}`); return; }
    await rm(file, { force: true });
  }
  try { await writeFile(file, "", { flag: "wx" }); } catch { return; }
  try {
    const arc = increment ? (await storytree(["library", "read", increment, "--field", "arc"])).trim() : "";
    const machine = hostname();
    const raised = await storytree(["question", "new", "--arc", arc || TOKEN_ARC, ...(kimi ? kimiKeyQuestion(machine, increment) : [
      "--title", `Make a new lane token for ${machine}`,
      "--stakes", `No pool lane, fix session or release fix on ${machine} starts until it has its own lane token: lanes run only on that token, never on the machine's claude.ai login (ADR-1175).`,
      "--statement", "The lane runner found no lane token (CLAUDE_CODE_OAUTH_TOKEN, in its environment or ~/.storytree/secrets.json), or an empty one, so it started no lane. Will you make a new one and put it there?",
      "--context", `Lanes stay queued and start again on their own once the token is in place. The runner asks this once, while this question stands open, however often it retries.${increment ? ` First refused: ${increment}.` : ""}`,
      "--options", `A. Make a new token with \`claude setup-token\` on ${machine} and save it as CLAUDE_CODE_OAUTH_TOKEN in ~/.storytree/secrets.json, then settle this question. B. Leave the pool stopped for now: write pool-stop in the lanes folder.`])]);
    const id = /question_\w+/.exec(raised)?.[0];
    if (!id) throw new Error("no question id in its answer");
    await writeFile(file, id);
    dated(`no lane token: asked the owner to make one in ${id}`);
  } catch (error) {
    await rm(file, { force: true });
    dated(`no lane token, and asking the owner for one failed: ${String(error.message).split("\n")[0]}`);
  }
}

async function letGo({ session, reason, storytree, dated }) {
  if (!session) return { released: [], refused: [] };
  const claims = () => storytree(["noticeboard"]).then((board) => board.split("\n").flatMap((line) => {
    const held = /^\s*- (?:increment|capability) (\S+)\s/.exec(line);
    return held && line.includes(` ${session} (`) ? [held[1]] : [];
  }), (error) => { dated(`storytree noticeboard refused: ${firstLine(error)}`); return null; });
  const held = await claims();
  if (!held) return { released: [], refused: [], unread: true };
  const refused = new Map();
  for (const id of held) {
    await storytree(["workspace", "release", id, "--holder", session, "--reason", reason], { as: POOL_SESSION }).catch((error) => refused.set(id, firstLine(error)));
  }
  const left = refused.size ? await claims() : null;
  if (left) for (const id of refused.keys()) if (!left.includes(id)) refused.delete(id);
  for (const [id, why] of refused) dated(`storytree workspace release ${id} refused: ${why}`);
  return { released: held.filter((id) => !refused.has(id)), refused: [...refused] };
}

const RECORDS = "running-lanes";

export function laneRecord({ lanesDir, name, facts, dated }) {
  const folder = join(lanesDir, RECORDS), file = join(folder, `${name}.json`);
  try {
    if (!facts) return rmSync(file, { force: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(`${file}.part`, JSON.stringify(facts));
    renameIntoPlaceSync(`${file}.part`, file);
  } catch (error) { dated(`lane record ${name} not ${facts ? "kept" : "removed"}: ${firstLine(error)}`); }
}

export async function endLeftLane({ lanesDir, name, facts, why, sessionOf, storytreeFor, exited, dated }) {
  const { increment, project, cwd, log } = facts;
  try {
    const session = facts.session ?? (log && await sessionOf(log));
    if (session) await Promise.resolve().then(() => exited({ session, source: "tool", kind: "turn-ended", background: 0, exits: true }, project))
      .catch((error) => dated(`session ${session}'s exit not recorded: ${firstLine(error)}`));
    const { released, unread } = await letGo({ session, reason: "the lane was left without a runner; released by the pool", storytree: storytreeFor(project, cwd), dated });
    if (unread) return;
    dated(`${why} ${increment}: session ${session ?? "unknown"}, released ${released.join(", ") || "no claims"}`);
    laneRecord({ lanesDir, name, dated });
  } catch (error) { dated(`the lane left on ${increment} not ended: ${firstLine(error)}`); }
}

export async function endLeftLanes({ lanesDir, mine, engineRuns, ...ending }) {
  for (const file of await readdir(join(lanesDir, RECORDS)).catch(() => [])) {
    const name = file.replace(/\.json$/, "");
    if (name === file || mine.has(name)) continue;
    const facts = await readFile(join(lanesDir, RECORDS, file), "utf8").then(JSON.parse).catch(() => undefined);
    if (facts && !await engineRuns(facts.pid)) await endLeftLane({ lanesDir, name, facts, why: "ended the lane left on", ...ending });
  }
}

export async function releaseClaims(lane) {
  return (await letGo(lane)).released;
}

export async function leaveResidue({ increment, session, logs, storytree, day, dated }) {
  const tell = (args) => storytree(args).catch((error) => { dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${String(error.message).split("\n")[0]}`); return ""; });
  const { released, refused, unread } = await letGo({ session, reason: "the lane ended twice having left nothing; released by the lane runner", storytree, dated });
  const body = (await tell(["library", "read", increment, "--field", "body"])).trimEnd();
  const freed = released.length || !refused.length ? [`Released its session ${session}'s claims${released.length ? ` (${released.join(", ")})` : " (none held)"}.`] : [];
  const kept = refused.length ? [`Its session ${session}'s claims still held, their release refused: ${refused.map(([id, why]) => `${id} (${why})`).join("; ")}.`] : [];
  const claims = !session ? "Its session id was not in its log, so no claim was released."
    : unread ? `Its session ${session}'s claims could not be read, so none was released.` : [...freed, ...kept].join(" ");
  const residue = `Residue (lane runner, ${day}): a pool lane's engine exited 0 having left no report and pushed no branch for this increment, twice (started, then resumed once).`
    + ` ${claims}`
    + ` Logs: ${logs.join(", ")}. Read the logs and any worktree it left before starting again.`;
  await tell(["arc", "increment", "edit", increment, "--body", body ? `${body}\n\n${residue}` : residue]);
  dated(`residue written on ${increment}${released.length ? `; released ${released.join(", ")}` : ""}`);
}

const firstLine = (error) => String(error?.stderr || error?.message || error).trim().split("\n")[0];

async function recoveryDiagnostics(logs) {
  const found = [];
  for (const log of logs) {
    const err = `${log.replace(/\.log$/, "")}.err`;
    const output = await readFile(log, "utf8").then((text) => ({ text }), (error) => ({ error }));
    const errors = await readFile(err, "utf8").then((text) => ({ text }), (error) => ({ error }));
    const events = [];
    if (output.text !== undefined) for (const line of output.text.trimEnd().split("\n").slice(-20)) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (!event || typeof event !== "object") continue;
      if (event.type === "result" && ("result" in event || "error" in event)) events.push({ result: event.result, error: event.error });
      if (event.type === "error" || event.type === "turn.failed") events.push({ error: event.error ?? event.message });
    }
    found.push(`${log}; corresponding err ${err}: diagnostic JSON result/error ${output.error ? `unreadable (${firstLine(output.error)})` : events.length ? JSON.stringify(events) : "none"}; stderr ${errors.error ? `unreadable (${firstLine(errors.error)})` : errors.text.trim() ? errors.text.trimEnd().split("\n").slice(-5).join("\n") : "none"}`);
  }
  return found.join("\n") || "none";
}

async function recoveryWorktrees({ increment, git, roots }) {
  const mark = `increment-${increment.replace(/^increment_/, "")}`;
  const found = [];
  for (const { label, folder } of roots) {
    let listing;
    try { listing = await Promise.resolve().then(() => git(["worktree", "list", "--porcelain"], folder)); }
    catch (error) { found.push(`${label} repository ${folder}: worktrees unreadable (${firstLine(error)})`); continue; }
    const matching = [];
    for (const record of String(listing).split(/\r?\n\r?\n/)) {
      const lines = record.split(/\r?\n/);
      const path = lines.find((line) => line.startsWith("worktree "))?.slice(9);
      const ref = lines.find((line) => line.startsWith("branch "))?.slice(7);
      if (path && ref?.includes(mark)) matching.push({ path, branch: ref.replace(/^refs\/heads\//, "") });
    }
    if (!matching.length) found.push(`${label} repository ${folder}: no matching worktrees`);
    for (const { path, branch } of matching) {
      let changes, unpushed;
      try {
        const status = await Promise.resolve().then(() => git(["status", "--porcelain"], path));
        const count = String(status).split("\n").filter(Boolean).length;
        changes = `${count} uncommitted change${count === 1 ? "" : "s"}`;
      } catch (error) { changes = `uncommitted changes unreadable (${firstLine(error)})`; }
      try {
        const reading = String(await Promise.resolve().then(() => git(["rev-list", "--count", "HEAD", "--not", "--remotes"], path))).trim();
        if (!/^\d+$/.test(reading)) throw new Error(`not a commit count: ${reading || "empty"}`);
        const count = Number(reading);
        unpushed = `${count} unpushed commit${count === 1 ? "" : "s"}`;
      } catch (error) { unpushed = `unpushed commits unreadable (${firstLine(error)})`; }
      found.push(`${label} repository: worktree ${path}; branch ${branch}; ${changes}; ${unpushed}`);
    }
  }
  return found.join("\n");
}

export async function recoveryRoots({ cwd, env, home }) {
  const { factoryFolder } = await import("@storytree/project-and-caller");
  const clone = env.STORYTREE_FACTORY || factoryFolder(join(home, ".storytree", "0.3")).folder;
  return [{ label: "storytree", folder: cwd }, ...(existsSync(join(clone, ".git")) ? [{ label: "factory", folder: clone }] : [])];
}

async function recoveryDetail({ failure, started, why, logs, increment, git, roots }) {
  const current = failure ?? { at: started, why, logs };
  const files = current.logs ?? logs;
  const diagnostics = await recoveryDiagnostics(files).catch((error) => `unreadable (${firstLine(error)})`);
  const worktrees = await recoveryWorktrees({ increment, git, roots }).catch((error) => `worktrees unreadable (${firstLine(error)})`);
  return ` This failure: ${current.at ?? started}: ${current.why ?? why}. Logs and engine diagnostics:\n${diagnostics}\nWorktrees:\n${worktrees}\nWarning: library records may describe unbuilt behaviour and must be checked against the branch.`;
}

function noMoreResidue({ failures, increment, project, day }) {
  return `Residue (lane runner, ${day}): this increment's pool lanes failed ${failures.length} times, so the pool offers it no more (Agent runner 2.27) until a session that fixed the cause offers it again, from the storytree checkout: node --import tsx ${LOCAL_RUNNER}/feed.mjs reoffer ${increment}${project === "storytree" ? "" : ` --project ${project}`} --reason "what was fixed" (2.28).`
    + ` Each failure: ${failures.map((one, n) => `${n + 1}. ${one.at}: ${one.why}${one.logs?.length ? ` (${one.logs.join(", ")})` : ""}`).join("; ")}.`
    + " Read those logs and any worktree they left before starting again.";
}

export async function laneFailed({ increment, project, why, logs, lane, started, failed, storytree, day, dated, git, roots, recovery = false, release = true }) {
  const failures = await Promise.resolve().then(() => failed({ increment, why, logs, ...(lane ? { lane } : {}), started }, project))
    .catch((error) => { dated(`failed lane on ${increment} not recorded: ${String(error.message).split("\n")[0]}`); return null; });
  const releaseLaneClaims = async () => {
    const released = release ? await releaseClaims({ session: lane, reason: `the lane failed (${why}); released by the lane runner`, storytree, dated }) : [];
    if (released.length) dated(`released ${lane}'s claims: ${released.join(", ")}`);
  };
  if (failures && recovery) {
    const detail = await recoveryDetail({ failure: failures.at(-1), started, why, logs, increment, git, roots });
    const residue = `${failures.length === LANE_FAILURES ? noMoreResidue({ failures, increment, project, day }) : `Residue (lane runner, ${day}): a pool lane failed: ${why}.`}${detail}`;
    try {
      await appendResidue({ increment, residue, storytree, dated, required: true });
    } catch (error) {
      await releaseLaneClaims();
      throw error;
    }
    dated(`residue written on ${increment}`);
  }
  await releaseLaneClaims();
  if (!failures) return;
  dated(`lane on ${increment} failed (${why}): ${failures.length} of ${LANE_FAILURES}`);
  if (recovery || failures.length !== LANE_FAILURES) return;
  await appendResidue({ increment, residue: noMoreResidue({ failures, increment, project, day }), storytree, dated });
  dated(`residue written on ${increment}: the pool offers it no more`);
}

export async function appendResidue({ increment, residue, storytree, dated, required = false }) {
  const tell = (args) => required ? storytree(args) : storytree(args).catch((error) => { dated(`storytree ${args.slice(0, 3).join(" ")} refused: ${String(error.message).split("\n")[0]}`); return ""; });
  const body = (await tell(["library", "read", increment, "--field", "body"])).trimEnd();
  await tell(["arc", "increment", "edit", increment, "--body", body ? `${body}\n\n${residue}` : residue]);
}
