import { test } from "@playwright/test";
import { layoutCase, LAYOUT_TITLE, LAYOUT_VIEWPORT } from "../../shared/layout.js";

test.use({ viewport: LAYOUT_VIEWPORT });
test(LAYOUT_TITLE, async ({ page, browser }) => { console.log(`TRIAL chrome=${browser.version()}`); await layoutCase(page); });
