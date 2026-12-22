import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import type { Line } from "@storytree/library";
import { boardView, type BoardSnapshot } from "../board/board.js";
import { arcSmokeProblems, type ArcDrawn } from "../board/smoke.js";
import type { BoardReads } from "../board/reads.js";
import { smokeArcSurface } from "./smoke.js";
import { dayOf } from "../board/closed-range.js";
import { boardLog } from "../testing/board-log.js";
import { stubMarks } from "../testing/marks.js";
import { scriptedReading } from "../testing/reading.js";
import { record } from "../testing/records.js";
import { mountArcSurface } from "./mount.js";

test("9.3 the public smoke check visits the mounted scopes and opens every root arc's caret, judging only drawn chips and root bars", async (t) => {
  const page = new Window({ url: "https://storytree.test" });
  const document = page.document as unknown as Document;
  let surface: ReturnType<typeof mountArcSurface> | undefined;
  const globals = { document: page.document, HTMLElement: page.HTMLElement, localStorage: page.localStorage };
  const previous = new Map(Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  t.after(async () => {
    surface?.stop();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    await page.happyDOM.abort();
  });

  const arc = (id: string, state: "active" | "parked" | "closed" = "active") => ({
    arc: record(id, "arc", { title: id, intent: `Build ${id}`, endState: "Done" }), state, ...(state === "closed" ? { closed: dayOf(Date.now()) } : {}),
    increments: [record(`${id}-work`, "increment", { arc: id, title: `${id} work`, objective: id, body: id, status: "proposal" })],
    questions: [],
  });
  const snapshot: BoardSnapshot = {
    arcs: [arc("build"), arc("release"), arc("branch"), arc("hidden"), arc("other"), arc("follow"), arc("later", "parked"), arc("done", "closed")],
    waits: {
      release: [{ on: "build", reason: "Build first", forGood: false }],
      branch: [{ on: "build", reason: "Build first", forGood: false }],
      hidden: [{ on: "release", reason: "Release first", forGood: false }],
      follow: [{ on: "other", reason: "Other work first", forGood: false }],
    },
    heldOn: {},
  };
  const at = new Date().toISOString();
  const lines: Line[] = [
    { seq: 1, project: "p", session: "s", harness: "codex", source: "hook", kind: "session-started", at },
    { seq: 2, project: "p", session: "s", harness: "codex", source: "tool", kind: "claimed", increment: "build-work", reason: "Build it", at },
  ];
  const held = { claims: [{ session: "s", label: "Codex", increment: "build-work", reason: "Build it", since: at, holder: "live" as const }],
    sessions: [{ session: "s", label: "Codex", startedAt: at, lastSeenAt: at, hooksRunning: true }] };
  const log = async () => boardLog(held);
  const reads: BoardReads = {
    changesSince: async () => ({ changes: [], cursor: 0 }),
    linesSince: async (_project, cursor) => ({ lines: lines.filter((line) => line.seq > cursor), cursor: 2 }),
    boardArcs: async () => snapshot.arcs, closedArcs: async () => [],
    holds: async () => ({ waits: snapshot.waits, heldOn: snapshot.heldOn }),
  };
  surface = mountArcSurface(document.body, { project: "p", reads, reading: scriptedReading(held), marks: stubMarks });
  const observed: { scope: string; drawn: ArcDrawn }[] = [];
  const execution = {
    async executeJavaScript(code: string): Promise<unknown> {
      const result = await page.eval(code);
      if (result && typeof result === "object" && "arcs" in result) {
        observed.push({
          scope: document.querySelector('[data-arc-scope][aria-pressed="true"]')!.getAttribute("data-arc-scope")!,
          drawn: JSON.parse(JSON.stringify(result)),
        });
      }
      return result;
    },
  };
  assert.deepEqual(await smokeArcSurface(execution, "p", reads, log), []);
  assert.deepEqual(observed.map(({ scope }) => scope), ["active", "parked", "closed"]);
  assert.deepEqual({ ...observed[0]!.drawn, arcs: new Set(observed[0]!.drawn.arcs) }, {
    arcs: new Set(["build", "release", "branch", "other", "follow"]), increments: ["build-work", "other-work"],
    holders: [{ work: "build-work", session: "s", label: "Codex" }],
  });
  assert.deepEqual(observed[1]!.drawn.arcs, ["later"]);
  assert.deepEqual(observed[1]!.drawn.increments, ["later-work"]);
  assert.deepEqual(observed[2]!.drawn.arcs, ["done"]);
  assert.deepEqual(observed[2]!.drawn.increments, ["done-work"]);
  assert.equal(document.querySelector('[data-arc-scope="active"]')!.getAttribute("aria-pressed"), "true");
  assert.equal(document.querySelector('[data-arc-queue="build"]')!.getAttribute("aria-expanded"), "true");
  assert.equal(document.querySelector('[data-arc-queue="other"]')!.getAttribute("aria-expanded"), "true");
  assert.equal(document.querySelector(".arc-queue-more")!.textContent, "+1");
  assert.ok(document.querySelector('[data-arc-id="hidden"]') === null);
  assert.ok(document.querySelector('[data-increment-id="release-work"]') === null);
  assert.ok(document.querySelector('details[data-fold-key="rail:build:increment:build-work"]'), "an open caret's increment rows are there, yet not counted as drawn bars");

  const missing = arc("missing");
  assert.deepEqual(await smokeArcSurface(execution, "p", { ...reads, boardArcs: async () => [...snapshot.arcs, missing] }, log),
    ["arc not drawn: missing", "increment not drawn: missing work"]);
});

test("9.3 the smoke check counts an increment a strip's mark folds as drawn, and asks no flag of its holder, which the mark hides", () => {
  const work = record("held", "increment", { arc: "a", title: "Held work", objective: "o", body: "b", status: "proposal" });
  const at = new Date().toISOString();
  const board = boardView({ arcs: [{ arc: record("a", "arc", { title: "A", intent: "i", endState: "e" }), state: "active", increments: [work], questions: [] }], waits: {}, heldOn: {} },
    boardLog({
      claims: [{ session: "s", label: "Codex", increment: "held", reason: "Build it", since: at, holder: "live" }],
      sessions: [{ session: "s", label: "Codex", startedAt: at, lastSeenAt: at, hooksRunning: true }],
    }), new Date());
  assert.deepEqual(arcSmokeProblems(board, { arcs: ["a"], increments: ["held"], holders: [], folded: ["held"] }), []);
  assert.deepEqual(arcSmokeProblems(board, { arcs: ["a"], increments: ["held"], holders: [] }), ["holder not drawn: Codex on Held work"]);
});
