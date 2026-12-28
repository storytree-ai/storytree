import { test } from "node:test";
import { playwright } from "./lib.js";
import { mapCase, MAP_TITLE, MAP_VIEWPORT } from "../shared/map.js";

test(MAP_TITLE, async t => {
  const browser = await playwright.chromium.launch({ channel: "chrome", headless: true });
  t.after(() => browser.close());
  console.log(`TRIAL chrome=${browser.version()}`);
  await mapCase(await browser.newPage({ viewport: MAP_VIEWPORT }));
});
