import { test } from "@playwright/test";
import { nothing } from "./no-such-file.js";
test("9.7 in a file that does not load", () => { nothing(); });
