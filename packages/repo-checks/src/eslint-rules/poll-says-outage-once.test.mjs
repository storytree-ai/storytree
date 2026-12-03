// Capability 8 · Storytree's own test and gate entries.
import assert from "node:assert/strict";
import { test } from "node:test";

import * as oxlint from "../oxlint.mjs";
import plugin from "./index.mjs";

const rule = plugin.rules["poll-says-outage-once"];
const RULE = "storytree/poll-says-outage-once";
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
const SOURCE = "packages/app/src/updates/follow-releases.ts";
const code = (...lines) => lines.join("\n").replaceAll("#{", "${");
const refused = (line, text, filename = SOURCE) => ({ code: text, filename, errors: [{ messageId: "everyTick", line }] });
const passes = (text, filename = SOURCE) => ({ code: text, filename });

const UPDATER = code(
  "export function keepCheckingReleases(updater: { check(): Promise<string> }, log: { error(error: unknown): void }, every = 180_000) {",
  "  const check = async (): Promise<void> => {",
  "    try {",
  "      await updater.check();",
  "    } catch (error) { log.error(error); }",
  "  };",
  "  const timer = setInterval(() => void check(), every);",
  "  timer.unref();",
  "}",
);

const READ_WINDOW = code(
  "export function createKnowledgeCore(project: string, host: { windowReading(project: string, session: string): Promise<unknown> }) {",
  "  let shown: unknown;",
  "  let timer: ReturnType<typeof setInterval> | undefined;",
  "  const readWindow = (session: string): void => {",
  "    host.windowReading(project, session).then((window) => {",
  "      shown = window;",
  "    }, (error: unknown) => {",
  "      console.error(\"knowledge-core: the selected session's window could not be read\", error);",
  "    });",
  "  };",
  "  return {",
  "    select(session: string) {",
  "      readWindow(session);",
  "      timer = setInterval(() => readWindow(session), 10_000);",
  "    },",
  "  };",
  "}",
);

const REARMED = code(
  "let timer: ReturnType<typeof setTimeout> | undefined;",
  "export function refresh(read: () => Promise<void>): void {",
  "  read().catch((error) => {",
  "    console.error(\"sessions could not be refreshed\", error);",
  "  }).finally(() => {",
  "    timer = setTimeout(() => void refresh(read), 3000);",
  "  });",
  "}",
);

const TEMPLATE = code(
  "export function watch(read: () => Promise<void>, log: { error(line: string): void }) {",
  "  const poll = async () => {",
  "    try {",
  "      await read();",
  "    } catch (error) {",
  "      log.error(`the reading failed: #{(error as Error).message}`);",
  "    }",
  "  };",
  "  return setInterval(() => void poll(), 5000);",
  "}",
);

const BY_REFERENCE = code(
  "export function watch(read: () => Promise<void>, log: { error(error: unknown): void }) {",
  "  const poll = async () => {",
  "    try {",
  "      await read();",
  "    } catch (error) { log.error(error); }",
  "  };",
  "  return setInterval(poll, 5000);",
  "}",
);

test("8.29 · storytree/poll-says-outage-once refuses, in a non-test source file under packages/ or apps/, a console.error or <name>.error call passing the caught error (a catch clause's, a .catch or .then rejection handler's) inside a setInterval callback, a setTimeout callback re-arming its own function, or a same-file function either calls by name; its message names escape_221a8ba4aaf6 and outageSaidOnce; the same catch outside a poll, a one-shot setTimeout, a failure told to outageSaidOnce's failed, a line not using the error, a test file and a file outside packages/ and apps/ pass", () => {
  const message = rule?.meta?.messages?.everyTick ?? "";
  assert.match(message, /escape_221a8ba4aaf6/);
  assert.match(message, /outageSaidOnce/);

  lint({
    valid: [
      passes(code(
        "export async function checkOnce(updater: { check(): Promise<string> }, log: { error(error: unknown): void }) {",
        "  try {",
        "    await updater.check();",
        "  } catch (error) { log.error(error); }",
        "}",
      )),
      passes(code(
        "export async function checkOnce(updater: { check(): Promise<string> }, log: { error(error: unknown): void }) {",
        "  try {",
        "    await updater.check();",
        "  } catch (error) { log.error(error); }",
        "}",
        "export function keepTicking(tick: () => void) {",
        "  setInterval(() => tick(), 1000);",
        "}",
      )),
      passes(code(
        "export function remindLater(read: () => Promise<void>) {",
        "  const once = async () => {",
        "    try {",
        "      await read();",
        "    } catch (error) { console.error(\"the reminder failed\", error); }",
        "  };",
        "  setTimeout(() => void once(), 1000);",
        "}",
      )),
      passes(code(
        "export function keepCheckingReleases(updater: { check(): Promise<string> }, outage: { failed(what: string, error: unknown): void; answered(): void }) {",
        "  const check = async (): Promise<void> => {",
        "    try {",
        "      await updater.check();",
        "      outage.answered();",
        "    } catch (error) { outage.failed(\"the release check failed\", error); }",
        "  };",
        "  setInterval(() => void check(), 180_000);",
        "}",
      )),
      passes(code(
        "export function keepCheckingReleases(updater: { check(): Promise<string> }, log: { error(line: string): void }) {",
        "  const check = async (): Promise<void> => {",
        "    try {",
        "      await updater.check();",
        "    } catch { log.error(\"the release check failed\"); }",
        "  };",
        "  setInterval(() => void check(), 180_000);",
        "}",
      )),
      passes(code(
        "export function keepCheckingReleases(updater: { check(): Promise<string> }, log: { error(line: string): void }) {",
        "  const check = async (): Promise<void> => {",
        "    try {",
        "      await updater.check();",
        "    } catch (error) { log.error(\"the release check failed\"); }",
        "  };",
        "  setInterval(() => void check(), 180_000);",
        "}",
      )),
      passes(UPDATER, "packages/app/src/updates/follow-releases.test.ts"),
      passes(UPDATER, "scripts/follow-releases.ts"),
    ],
    invalid: [
      refused(5, UPDATER),
      refused(8, READ_WINDOW, "packages/knowledge-core/src/view/surface.tsx"),
      refused(4, REARMED, "packages/forest/src/view/sessions-list.ts"),
      refused(6, TEMPLATE),
      refused(5, BY_REFERENCE),
      refused(5, UPDATER, "apps/desktop/src/updates.ts"),
    ],
  }, "ts");
});

test("8.29 · through pnpm lint's config, the pre-fix release check's catch in a package's source is one storytree/poll-says-outage-once hit at its line naming escape_221a8ba4aaf6, and the same text in a test file or outside packages/ and apps/ is none", () => {
  const [hits, inTest, outside] = oxlint.ruleHits(["packages/app/src/updates/follow-releases.ts", "packages/app/src/updates/follow-releases.test.ts", "scripts/follow-releases.ts"].map((file) => ({ file, text: UPDATER })))
    .map((each) => each.filter(({ rule: id }) => id === "storytree/poll-says-outage-once"));
  assert.deepEqual(hits.map(({ line }) => line), [5]);
  assert.match(hits[0].message, /escape_221a8ba4aaf6/);

  assert.deepEqual(inTest, []);
  assert.deepEqual(outside, []);
});

const UNREADABLE = [
  "const unreadable = (error: unknown): null => {",
  "  console.error(\"ci-times: the CI reading could not be read\", error);",
  "  return null;",
  "};",
];

const NAMED_CATCH = code(
  ...UNREADABLE,
  "export function showCiTimes(read: () => Promise<string>, paint: (reading: string) => void, everyMs: number) {",
  "  const draw = async (): Promise<void> => {",
  "    const reading = await read().catch(unreadable);",
  "    if (reading !== null) paint(reading);",
  "  };",
  "  void draw();",
  "  setInterval(() => void draw(), everyMs);",
  "}",
);

const NAMED_THEN = code(
  "export function showCiTimes(read: () => Promise<string>, paint: (reading: string) => void, everyMs: number) {",
  "  const draw = (): void => {",
  "    read().then(paint, unreadable);",
  "  };",
  "  setInterval(draw, everyMs);",
  "}",
  "function unreadable(error: unknown): void {",
  "  console.error(\"ci-times: the CI reading could not be read\", error);",
  "}",
);

const ONCE_OUTSIDE_POLL = code(
  ...UNREADABLE,
  "export async function readCiTimesOnce(read: () => Promise<string>): Promise<string | null> {",
  "  return await read().catch(unreadable);",
  "}",
  "export function keepTicking(tick: () => void) {",
  "  setInterval(() => tick(), 1000);",
  "}",
);

const CI_TIMES = "packages/ci-health/src/ci-times/view.ts";
const pollHits = (...texts) => oxlint.ruleHits(texts.map((text) => ({ file: CI_TIMES, text })))
  .map((each) => each.filter(({ rule: id }) => id === "storytree/poll-says-outage-once"));

test("8.29 · storytree/poll-says-outage-once refuses a .catch rejection handler passed by the name of a function in the same file, at that function's console.error of its error, when a setInterval poll reaches the .catch, which through pnpm lint's config is one hit at that line naming escape_221a8ba4aaf6; the same named handler on a read outside any poll, none there too, and a named handler in a poll not passing its error, pass", () => {
  lint({
    valid: [
      passes(ONCE_OUTSIDE_POLL, CI_TIMES),
      passes(code(
        "const unreadable = (error: unknown): null => {",
        "  console.error(\"ci-times: the CI reading could not be read\");",
        "  return null;",
        "};",
        "export function showCiTimes(read: () => Promise<string>, paint: (reading: string) => void, everyMs: number) {",
        "  const draw = async (): Promise<void> => {",
        "    const reading = await read().catch(unreadable);",
        "    if (reading !== null) paint(reading);",
        "  };",
        "  setInterval(() => void draw(), everyMs);",
        "}",
      ), CI_TIMES),
    ],
    invalid: [
      refused(2, NAMED_CATCH, CI_TIMES),
    ],
  }, "ts");

  const [inPoll, outsidePoll] = pollHits(NAMED_CATCH, ONCE_OUTSIDE_POLL);
  assert.deepEqual(inPoll.map(({ line }) => line), [2]);
  assert.match(inPoll[0].message, /escape_221a8ba4aaf6/);
  assert.deepEqual(outsidePoll, []);
});

test("8.29 · storytree/poll-says-outage-once refuses a .then rejection handler passed by the name of a function declared in the same file, at that function's console.error of its error, when setInterval polls the function holding the .then by reference, which through pnpm lint's config is one hit at that line naming escape_221a8ba4aaf6", () => {
  lint({
    valid: [],
    invalid: [
      refused(8, NAMED_THEN, CI_TIMES),
    ],
  }, "ts");

  const [hits] = pollHits(NAMED_THEN);
  assert.deepEqual(hits.map(({ line }) => line), [8]);
  assert.match(hits[0].message, /escape_221a8ba4aaf6/);
});

const JOURNEY = "packages/app-setup/src/journey-events/runtime.ts";

const journeyFlush = (...caught) => code(
  "export function startJourney(journey: { flush(transport: unknown): Promise<void> } | undefined, options: { transport: unknown }) {",
  "  async function flush(): Promise<void> {",
  "    try {",
  "      await journey?.flush(options.transport);",
  "    } catch (error) {",
  ...caught.map((line) => `      ${line}`),
  "    }",
  "  }",
  "  const timer = setInterval(() => { void flush(); }, 30_000);",
  "  return () => clearInterval(timer);",
  "}",
);

const DERIVED = journeyFlush(
  "const why = error instanceof Error ? error.message : String(error);",
  "console.error(`journey: the queued events could not be sent: #{why}`);",
);

const CHAINED = journeyFlush(
  "const a = error;",
  "const b = (a as Error).message;",
  "console.error(b);",
);

const UNRELATED = journeyFlush(
  "const when = new Date().toISOString();",
  "console.error(`journey: the queued events could not be sent at #{when}`);",
);

const DERIVED_ONCE = code(
  "export async function flushOnce(journey: { flush(transport: unknown): Promise<void> } | undefined, options: { transport: unknown }): Promise<void> {",
  "  try {",
  "    await journey?.flush(options.transport);",
  "  } catch (error) {",
  "    const why = error instanceof Error ? error.message : String(error);",
  "    console.error(`journey: the queued events could not be sent: #{why}`);",
  "  }",
  "}",
  "export function keepTicking(tick: () => void) {",
  "  setInterval(() => tick(), 1000);",
  "}",
);

const DERIVED_HANDLER = code(
  "export function watch(read: () => Promise<void>, log: { error(line: string): void }) {",
  "  const poll = (): void => {",
  "    read().catch((error: unknown) => {",
  "      let why = String(error);",
  "      log.error(`the reading failed: #{why}`);",
  "    });",
  "  };",
  "  return setInterval(poll, 5000);",
  "}",
);

test("8.29 · storytree/poll-says-outage-once refuses a console.error or <name>.error call in a setInterval poll whose argument uses a const or let derived from the caught error in the catch or rejection handler body (the drill_5b9807a7bc5a flush, a two-step chain, a let in a .catch handler), one report each at that call's line, which through pnpm lint's config is one hit at the drill's console.error line naming escape_221a8ba4aaf6; a const in the catch body not derived from the error, and the same derived log outside a poll, pass, none there too", () => {
  lint({
    valid: [
      passes(UNRELATED, JOURNEY),
      passes(DERIVED_ONCE, JOURNEY),
    ],
    invalid: [
      refused(7, DERIVED, JOURNEY),
      refused(8, CHAINED, JOURNEY),
      refused(5, DERIVED_HANDLER, JOURNEY),
    ],
  }, "ts");

  const [inPoll, outsidePoll] = oxlint.ruleHits([DERIVED, DERIVED_ONCE].map((text) => ({ file: JOURNEY, text })))
    .map((each) => each.filter(({ rule: id }) => id === "storytree/poll-says-outage-once"));
  assert.deepEqual(inPoll.map(({ line }) => line), [7]);
  assert.match(inPoll[0].message, /escape_221a8ba4aaf6/);
  assert.deepEqual(outsidePoll, []);
});
