import { test } from "@playwright/test";
test("9.4 before the death", () => {});
test("9.5 the process dies here", async () => { process.exit(7); });
test("9.6 after the death", () => {});
