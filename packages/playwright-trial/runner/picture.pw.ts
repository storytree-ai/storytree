import { expect, test } from "@playwright/test";
import { openMap, MAP_VIEWPORT } from "../shared/map.js";

test.use({ viewport: MAP_VIEWPORT });
test("3.901 the map looks like its saved picture", async ({ page }) => {
  await openMap(page);
  await expect(page).toHaveScreenshot("two-islands.png");
});
