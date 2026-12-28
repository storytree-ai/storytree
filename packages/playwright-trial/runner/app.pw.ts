import { _electron, test } from "@playwright/test";
import { appCase, APP_TITLE } from "../shared/app.js";

test(APP_TITLE, async () => { await appCase(_electron); });
