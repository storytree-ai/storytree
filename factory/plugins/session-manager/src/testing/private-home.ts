import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after } from "node:test";
import { removeTemp } from "@storytree/test-waits";

const home = mkdtempSync(path.join(os.tmpdir(), "session-manager-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
after(() => removeTemp(home));
