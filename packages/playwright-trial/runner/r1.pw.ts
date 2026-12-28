import { test } from "@playwright/test";
test("9.1 a test that never ends", async () => { await new Promise(() => { setInterval(() => {}, 1000); }); });
test("9.2 the test after it", () => {});
