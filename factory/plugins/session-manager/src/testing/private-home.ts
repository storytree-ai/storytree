import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const home = mkdtempSync(path.join(os.tmpdir(), "session-manager-home-"));
process.env.HOME = home;
process.env.USERPROFILE = home;
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
