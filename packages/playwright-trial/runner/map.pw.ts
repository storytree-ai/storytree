import { test } from "@playwright/test";
import { mapCase, MAP_TITLE, MAP_VIEWPORT } from "../shared/map.js";

test.use({ viewport: MAP_VIEWPORT });
test(MAP_TITLE, async ({ page, browser }) => { console.log(`TRIAL chrome=${browser.version()}`); await mapCase(page); });
