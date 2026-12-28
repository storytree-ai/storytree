import { test } from "node:test";
import { playwright } from "./lib.js";
test("9.3 a test that leaves its browser open", async () => { const b = await playwright.chromium.launch({ channel: "chrome" }); await b.newPage(); });
