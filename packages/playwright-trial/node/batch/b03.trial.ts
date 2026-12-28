import { test } from "node:test";
import { playwright } from "../lib.js";
import { layoutCase, LAYOUT_TITLE, LAYOUT_VIEWPORT } from "../../shared/layout.js";

test(LAYOUT_TITLE, async t => {
  const browser = await playwright.chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  console.log(`TRIAL chrome=${browser.version()}`);
  await layoutCase(await browser.newPage({ viewport: LAYOUT_VIEWPORT }));
});
