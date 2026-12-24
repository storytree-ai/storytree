import assert from "node:assert/strict";
import test from "node:test";

import { SETTINGS_CHANNELS } from "@storytree/project-and-caller/view";
import { LIFECYCLE_CHANNELS } from "@storytree/app/lifecycle/bridge";
import { PROJECTS_CHANNELS } from "@storytree/app/projects/bridge";
import { UPDATES_CHANNELS } from "@storytree/app/updates/bridge";
import { PAGE_READS_CHANNELS, SURFACES_CHANNELS } from "@storytree/app/surfaces";
import { FEEDBACK_IDENTITY_CHANNELS, SETUP_HELP_CHANNELS } from "@storytree/app-setup/bridge";
import { FOREST_CHANNELS } from "@storytree/forest/page";
import { JOURNEY_CHANNELS } from "@storytree/app-setup/journey-events/bridge";

import { createBridge } from "./bridge.js";
import { ConnectionError, LIBRARY_UNREACHABLE } from "@storytree/library/connection-error";

import { answerPage, sayOutagesOnce, UNREACHABLE_ANSWER } from "./page-operations.js";

test("8.1 a page operation a story declares reaches that story's answer in the main process, with the page's arguments", async () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc = { handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, listener); } };
  const heard: unknown[][] = [];
  const answer = (name: string) => async (...args: unknown[]) => { heard.push([name, ...args]); return `${name} answered`; };
  answerPage(ipc, JOURNEY_CHANNELS, { readJourney: answer("readJourney"), chooseJourney: answer("chooseJourney"), prepareJourneyDeletion: answer("prepareJourneyDeletion") });
  answerPage(ipc, SETTINGS_CHANNELS, { readSettings: answer("readSettings"), saveSetting: answer("saveSetting") });
  answerPage(ipc, SURFACES_CHANNELS, { readSurfaces: answer("readSurfaces"), saveSurface: answer("saveSurface") });
  answerPage(ipc, PAGE_READS_CHANNELS, Object.fromEntries(Object.keys(PAGE_READS_CHANNELS).map((method) => [method, answer(method)])) as Record<keyof typeof PAGE_READS_CHANNELS, ReturnType<typeof answer>>);
  answerPage(ipc, FOREST_CHANNELS, { codeSurvey: answer("codeSurvey"), pins: answer("pins") });

  const page = createBridge(async (channel, ...args) => handlers.get(channel)!({}, ...args)) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  assert.equal(await page.chooseJourney!(true), "chooseJourney answered");
  assert.equal(await page.saveSetting!("idle-after", ["30m"]), "saveSetting answered");
  assert.equal(await page.saveSurface!(["arcs", "off"]), "saveSurface answered");
  assert.equal(await page.readJourney!(), "readJourney answered");
  assert.equal(await page.windowReading!("storytree", "s1"), "windowReading answered");
  assert.equal(await page.codeSurvey!("storytree"), "codeSurvey answered");
  assert.deepEqual(heard, [["chooseJourney", true], ["saveSetting", "idle-after", ["30m"]], ["saveSurface", ["arcs", "off"]], ["readJourney"], ["windowReading", "storytree", "s1"], ["codeSurvey", "storytree"]]);
});

test("8.1 the app's own operations and the setup help's travel on the channels their stories declare, and reach those answers", async () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const ipc = { handle: (channel: string, listener: (event: unknown, ...args: unknown[]) => unknown) => { handlers.set(channel, listener); } };
  const heard: unknown[][] = [];
  const answers = <Channels extends Record<string, string>>(channels: Channels) =>
    Object.fromEntries(Object.keys(channels).map((name) => [name, async (...args: unknown[]) => { heard.push([name, ...args]); return `${name} answered`; }])) as { [Method in keyof Channels]: (...args: unknown[]) => Promise<string> };
  for (const channels of [UPDATES_CHANNELS, LIFECYCLE_CHANNELS, PROJECTS_CHANNELS, SETUP_HELP_CHANNELS, FEEDBACK_IDENTITY_CHANNELS]) answerPage(ipc, channels, answers(channels));

  const page = createBridge(async (channel, ...args) => handlers.get(channel)!({}, ...args), { feedbackIdentity: true });
  assert.equal(await page.checkForUpdates("check"), "checkForUpdates answered");
  assert.equal(await page.setSignIn(false), "setSignIn answered");
  assert.equal(await page.setInstallChoice("on quit" as never), "setInstallChoice answered");
  assert.equal(await page.chooseProject("tree"), "chooseProject answered");
  assert.equal(await page.deleteProject("tree", "tree", true), "deleteProject answered");
  assert.equal(await page.copyHelpText("words"), "copyHelpText answered");
  assert.equal(await page.feedbackIdentity!.signOut(), "signOut answered");
  assert.deepEqual(heard, [["checkForUpdates", "check"], ["setSignIn", false], ["setInstallChoice", "on quit"], ["chooseProject", "tree"], ["deleteProject", "tree", "tree", true], ["copyHelpText", "words"], ["signOut"]]);
});

test("8.8 · an unreachable library is said once per outage: its reads resolve, so no handler stack is logged, app.log gets one line as it starts and one as it ends, and the page is told it in plain words; any other failure still rejects", async () => {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const logged: string[] = [];
  const page = sayOutagesOnce({ handle: (channel, listener) => { handlers.set(channel, listener); } }, (line) => logged.push(line), () => false);
  let reachable = false;
  const refusal = () => new ConnectionError("unreachable", "Storytree could not reach the library at postgres://box:5432/.");
  const read = async () => { if (!reachable) throw refusal(); return "news"; };
  answerPage(page, PAGE_READS_CHANNELS, Object.fromEntries(Object.keys(PAGE_READS_CHANNELS).map((method) => [method, method === "projectTree" ? async () => { throw new Error("tree broken"); } : read])) as Record<keyof typeof PAGE_READS_CHANNELS, () => Promise<string>>);
  answerPage(page, SETTINGS_CHANNELS, { readSettings: async () => "settings", saveSetting: async () => undefined });

  const asked = (channel: string) => handlers.get(channel)!({});
  for (let poll = 0; poll < 5; poll++) {
    await assert.doesNotReject(Promise.resolve(asked(PAGE_READS_CHANNELS.changesSince)), "resolved, so Electron logs no stack");
    await asked(PAGE_READS_CHANNELS.linesSince);
  }
  assert.equal(await asked(SETTINGS_CHANNELS.readSettings), "settings");
  assert.equal(logged.length, 1, "one line as the outage starts, none per poll, and none ended by a read that needs no library");
  assert.match(logged[0]!, /library cannot be reached/i);
  await assert.rejects(Promise.resolve(asked(PAGE_READS_CHANNELS.projectTree)), /tree broken/, "a failure that is not an outage rejects in full");

  const bridge = createBridge(async (channel, ...args) => handlers.get(channel)!({}, ...args)) as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  await assert.rejects(bridge.changesSince!("storytree", 0), (error: Error) => error.message.startsWith(LIBRARY_UNREACHABLE), "the page reads the outage in the library's fixed words");

  reachable = true;
  assert.equal(await asked(PAGE_READS_CHANNELS.changesSince), "news");
  assert.equal(await asked(PAGE_READS_CHANNELS.linesSince), "news");
  assert.equal(logged.length, 2, "one line as it ends");
  assert.match(logged[1]!, /answers again/i);
});

function registered(stopping: () => boolean, operation: (event: unknown, ...args: unknown[]) => unknown) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
  const logged: string[] = [];
  sayOutagesOnce({ handle: (channel, listener) => { handlers.set(channel, listener); } }, (line) => logged.push(line), stopping).handle(PAGE_READS_CHANNELS.changesSince, operation);
  return { asked: async (...args: unknown[]) => handlers.get(PAGE_READS_CHANNELS.changesSince)!({}, ...args), logged };
}

test("1.7 · while the app is quitting, a page operation that fails because the app closed the library resolves with nothing and logs no line, one asked before the quit began included; not quitting, those failures are still logged, as is any other failure during a quit, and an operation that succeeds during one still answers", async () => {
  const notOpen = ["the library is not open", "The library is not open", "This library server connection is closed."];
  const poolEnded = "Cannot use a pool after calling end on the pool";
  const failingWith = (error: Error) => () => { throw error; };

  for (const cause of [...notOpen, poolEnded]) {
    const quitting = registered(() => true, failingWith(new Error(cause)));
    assert.deepEqual([await Promise.allSettled([quitting.asked()]), quitting.logged], [[{ status: "fulfilled", value: undefined }], []], `quitting: ${cause}`);
  }

  let stopping = false;
  let fail: (error: Error) => void = () => {};
  const late = registered(() => stopping, () => new Promise((_resolve, reject) => { fail = reject; }));
  const answer = late.asked();
  stopping = true;
  fail(new Error("This library server connection is closed."));
  assert.equal(await answer, undefined, "asked before the quit began, failed after it");
  assert.deepEqual(late.logged, []);

  for (const cause of notOpen) {
    const running = registered(() => false, failingWith(new Error(cause)));
    await assert.rejects(running.asked(), { message: cause }, `not quitting: ${cause}`);
  }
  const ended = registered(() => false, failingWith(new Error(poolEnded)));
  assert.deepEqual(await ended.asked(), { [UNREACHABLE_ANSWER]: poolEnded });
  assert.deepEqual(ended.logged, [`${LIBRARY_UNREACHABLE} (first failed on ${PAGE_READS_CHANNELS.changesSince}): ${poolEnded} Reads are said unreachable until it answers.`]);

  const broken = registered(() => true, failingWith(new Error("tree broken")));
  await assert.rejects(broken.asked(), { message: "tree broken" }, "a failure the quit does not cause rejects in full");
  for (const outage of [new ConnectionError("unreachable", "Storytree could not reach the library."), new Error("Connection terminated unexpectedly")]) {
    const cut = registered(() => true, failingWith(outage));
    assert.deepEqual(await cut.asked(), { [UNREACHABLE_ANSWER]: outage.message });
    assert.deepEqual(cut.logged, [`${LIBRARY_UNREACHABLE} (first failed on ${PAGE_READS_CHANNELS.changesSince}): ${outage.message} Reads are said unreachable until it answers.`]);
  }

  const saved: unknown[][] = [];
  const saving = registered(() => true, (_event, ...args) => { saved.push(args); return "saved"; });
  assert.equal(await saving.asked("idle-after", "30m"), "saved");
  assert.deepEqual(saved, [["idle-after", "30m"]]);
});

test("1.7 · while the app is quitting, a line carrying an error the app's own closing causes is not said; every other line, and every line while it is not quitting, is said unchanged", async () => {
  const { unlessClosedByQuitting } = await import("./page-operations.js");
  const closing = [
    "asking to report the app's errors: Cannot use a pool after calling end on the pool",
    "backups: This library server connection is closed.",
    "asking to report the app's errors: the library is not open",
    "backups: The library is not open",
    "releases: whether an agent is at work could not be read: Cannot use a pool after calling end on the pool Said once until it answers again.",
  ];
  const others = ["backups: 2 project snapshots in /home/me/.storytree/backups", "backups: Connection terminated unexpectedly", "releases: the library answers again"];
  const said: string[] = [];
  let stopping = false;
  const say = unlessClosedByQuitting((line) => said.push(line), () => stopping);

  for (const line of [...closing, ...others]) say(line);
  assert.deepEqual(said, [...closing, ...others], "not quitting");

  said.length = 0;
  stopping = true;
  for (const line of [...closing, ...others]) say(line);
  assert.deepEqual(said, others, "quitting");
});
