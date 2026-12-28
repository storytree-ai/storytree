import { test } from "node:test";
import { playwright } from "./lib.js";
import { appCase, APP_TITLE } from "../shared/app.js";

test(APP_TITLE, async () => { await appCase(playwright._electron); });
