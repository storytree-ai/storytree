import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { findBinaries, start } from "@storytree/local-postgres";

import { APP_OWNER, appHome } from "../../home.js";

const home = appHome();
await start({
  dataDir: home.pgdata,
  owner: APP_OWNER,
  bin: findBinaries({ resolveFrom: path.resolve(import.meta.dirname, "../../..") }),
});
const postmaster = Number(readFileSync(path.join(home.pgdata, "postmaster.pid"), "utf8").split("\n")[0]);
writeFileSync(path.join(home.dir, "stand-in.json"), JSON.stringify({ app: process.pid, postmaster }));
setInterval(() => {}, 1000);
