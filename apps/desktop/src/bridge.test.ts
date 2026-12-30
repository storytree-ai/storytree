import assert from "node:assert/strict";
import test from "node:test";

import { createBridge } from "./bridge.js";

test("8.7 a main-side failure reaches the page in its own words: a call whose main-process handler throws rejects with that error's message and name, without Electron's wrapper", async () => {
  const invoke = async (channel: string) => {
    if (channel === "storytree:start-mark") throw new Error(`Error invoking remote method '${channel}': ${String(new TypeError("Bad mark."))}`);
    throw new Error(`Error invoking remote method '${channel}': ${String(new Error("Only the installed app can open at sign-in."))}`);
  };
  const bridge = createBridge(invoke);
  await assert.rejects(bridge.setSignIn(true), (error: Error) => error.name === "Error" && error.message === "Only the installed app can open at sign-in.");
  await assert.rejects(bridge.startMark("shown"), (error: Error) => error.name === "TypeError" && error.message === "Bad mark.");
  const other = new Error("The window closed.");
  await assert.rejects(createBridge(async () => { throw other; }).readSignIn(), (error) => error === other);
});
