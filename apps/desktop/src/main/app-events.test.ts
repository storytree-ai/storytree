import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import { answerAppEvents } from "./app-events.js";

function event() {
  return { prevented: false, preventDefault() { this.prevented = true; } };
}

function lifecycle(secondStart: "show" | "reopen" | "quit" = "show") {
  const asked: string[] = [];
  return {
    asked,
    secondStart: (request?: { quit?: boolean }) => { asked.push(`second start${request?.quit ? " --quit" : ""}`); return secondStart; },
    windowClosed: () => { asked.push("window closed"); return "keep-running" as const; },
    quit: async () => { asked.push("quit"); },
  };
}

test("1.7 · closing the last window leaves the app running; quitting waits for the lifecycle's stop instead of ending at once, and a signal asks the app to quit", () => {
  const app = new EventEmitter(), signals = new EventEmitter();
  const life = lifecycle();
  const quits: string[] = [];
  answerAppEvents(app, signals, { lifecycle: life, showWindow: () => {}, quitApp: () => quits.push("app.quit") });
  app.emit("window-all-closed");
  const quitting = event();
  app.emit("before-quit", quitting);
  signals.emit("SIGTERM");
  assert.equal(quitting.prevented, true, "Electron's own quit is held while the lifecycle stops the database");
  assert.deepEqual(life.asked, ["window closed", "quit"]);
  assert.deepEqual(quits, ["app.quit"]);
});

test("1.27 · a second start shows the window unless the lifecycle holds it, and a Mac dock's activate is answered no longer", () => {
  const app = new EventEmitter(), signals = new EventEmitter();
  const shown: string[] = [];
  answerAppEvents(app, signals, { lifecycle: lifecycle("show"), showWindow: () => shown.push("shown"), quitApp: () => {} });
  app.emit("second-instance", event(), ["electron", "."]);
  app.emit("activate");
  assert.deepEqual(shown, ["shown"]);

  const held = new EventEmitter();
  const life = lifecycle("reopen");
  const heldShown: string[] = [];
  answerAppEvents(held, new EventEmitter(), { lifecycle: life, showWindow: () => heldShown.push("shown"), quitApp: () => {} });
  held.emit("second-instance", event(), ["electron", ".", "--quit"]);
  assert.deepEqual(heldShown, [], "a start the lifecycle holds for a reopen opens no window now");
  assert.deepEqual(life.asked, ["second start --quit"]);
});
