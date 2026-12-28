import { chromium, test } from "@playwright/test";
test("9.3 a test that leaves its browser open", async () => { const b = await chromium.launch({ channel: "chrome" }); await b.newPage(); });
