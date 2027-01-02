import assert from "node:assert/strict";
import { test } from "node:test";

import { ConnectionError } from "@storytree/library/connection-error";

import * as follow from "./follow-releases.js";
import { channelOffered, keepCheckingReleases, RELEASE_CHECK_EVERY_MS } from "./follow-releases.js";
import { appVersion } from "./version.js";

test("4.30 a following app checks for a release at start and every three minutes until it quits; a failed check is logged and the next goes ahead, and a waiting release says when it installs", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const answers: Array<string | Error> = ["none", new Error("offline"), "waiting"];
  const lines: string[] = [];
  let checks = 0;
  let stopped = false;
  const checking = keepCheckingReleases({
    updater: {
      check: async () => {
        const answer = answers[checks++] ?? "none";
        if (answer instanceof Error) throw answer;
        return answer;
      },
      stop: () => { stopped = true; },
    },
    log: { info: (line) => lines.push(line), error: (error) => lines.push(`error: ${(error as Error).message}`) },
    waiting: () => "installs at the next quiet moment",
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  await settle();
  assert.equal(checks, 1, "it checks as it starts");
  t.mock.timers.tick(RELEASE_CHECK_EVERY_MS - 1);
  await settle();
  assert.equal(checks, 1, "and not again before three minutes");
  t.mock.timers.tick(1);
  await settle();
  t.mock.timers.tick(RELEASE_CHECK_EVERY_MS);
  await settle();
  assert.equal(checks, 3, "a failed check does not stop the next");
  assert.deepEqual(lines, ["error: offline", "installs at the next quiet moment"]);
  assert.equal(RELEASE_CHECK_EVERY_MS, 180_000);

  checking.stop();
  assert.equal(stopped, true, "quitting stops the updater");
  t.mock.timers.tick(RELEASE_CHECK_EVERY_MS * 3);
  await settle();
  assert.equal(checks, 3, "and no check runs after it");
});

test("4.51 · release checks failing through a library outage say it once, as one line with no stack, then once that the library answers again when a check succeeds; any other failed check is logged in full each time", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const outage = new ConnectionError("unreachable", "The library cannot be reached: connect EHOSTUNREACH 192.0.2.1:5432");
  const broken = new Error("the release feed answered 500");
  const answers: Array<string | Error> = [outage, outage, outage, "none", "none", broken, broken];
  const said: Array<{ to: "info" | "error"; what: unknown }> = [];
  let checks = 0;
  const checking = keepCheckingReleases({
    updater: {
      check: async () => {
        const answer = answers[checks++] ?? "none";
        if (answer instanceof Error) throw answer;
        return answer;
      },
      stop: () => {},
    },
    log: { info: (line) => said.push({ to: "info", what: line }), error: (error) => said.push({ to: "error", what: error }) },
    waiting: () => "installs at the next quiet moment",
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const nextCheck = async () => { t.mock.timers.tick(RELEASE_CHECK_EVERY_MS); await settle(); };
  try {
    await settle();
    await nextCheck();
    await nextCheck();
    assert.equal(checks, 3);
    assert.equal(said.length, 1, "three checks failing through the outage say it once");
    const [line] = said;
    assert.equal(line?.to, "error");
    assert.equal(typeof line?.what, "string", "a line, not the error with its stack");
    assert.doesNotMatch(line?.what as string, /\n/, "one line");
    assert.match(line?.what as string, /The library cannot be reached: connect EHOSTUNREACH 192\.0\.2\.1:5432/);

    await nextCheck();
    assert.equal(said.length, 2);
    assert.equal(typeof said[1]?.what, "string");
    assert.match(said[1]?.what as string, /the library answers again$/);
    await nextCheck();
    assert.equal(said.length, 2, "a later success says nothing more");

    await nextCheck();
    await nextCheck();
    assert.equal(checks, 7);
    assert.deepEqual(said.slice(2), [{ to: "error", what: broken }, { to: "error", what: broken }], "any other failure is logged in full, each check");
  } finally {
    checking.stop();
  }
});

test("4.42 an installed app's start points the agents at its own build's copy of the tools, says which moved and which did not with why, and starts all the same", async () => {
  type Followed = { moved: string[]; notMoved: { agent: string; reason: string }[] } | undefined;
  const run = async (followed: () => Promise<Followed>) => {
    const lines: string[] = [];
    let asked = 0;
    await follow.followAgentTools({
      follow: () => { asked++; return followed(); },
      log: { log: (line) => lines.push(line), error: (line) => lines.push(`error: ${line}`) },
    });
    return { asked, lines };
  };
  assert.deepEqual(await run(async () => ({ moved: ["Claude Code", "Codex"], notMoved: [] })), { asked: 1, lines: ["Claude Code and Codex now run this build's copy of the agent tools"] });
  assert.deepEqual(await run(async () => ({ moved: ["Codex"], notMoved: [{ agent: "Claude Code", reason: "Install Claude Code, then retry." }] })), { asked: 1, lines: [
    "Codex now runs this build's copy of the agent tools",
    "error: Claude Code still runs an older copy of the agent tools, tried again at the next start: Install Claude Code, then retry.",
  ] });
  assert.deepEqual(await run(async () => undefined), { asked: 1, lines: [] }, "agents already on this build's copy are said nothing of");
  assert.deepEqual(await run(async () => ({ moved: [], notMoved: [] })), { asked: 1, lines: [] }, "nor is a move with no agent connected");
  assert.deepEqual(await run(async () => { throw new Error("disk full"); }), { asked: 1, lines: ["error: Agent tools could not be pointed at this build's: disk full"] });
});

test("4.32 the gear offers the update channel only in an installed app, and never in a smoke check", () => {
  assert.equal(channelOffered({ smoke: false, installed: true }), true);
  assert.equal(channelOffered({ smoke: false, installed: false }), false);
  assert.equal(channelOffered({ smoke: true, installed: true }), false);
});

test("4.33 the running app reports Electron's version when packaged, else its checkout's, else 0.3.0", () => {
  const source = (from: string) => from === "/checkout" ? { version: "0.3.57" } : undefined;
  assert.equal(appVersion({ packaged: true, packagedVersion: () => "0.3.60", appPath: "/checkout", source }), "0.3.60");
  assert.equal(appVersion({ packaged: false, packagedVersion: () => "0.3.60", appPath: "/checkout", source }), "0.3.57");
  assert.equal(appVersion({ packaged: false, packagedVersion: () => "0.3.60", appPath: "/elsewhere", source }), "0.3.0");
});
