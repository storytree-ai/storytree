import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { openJourney } from "@storytree/app-setup/journey-events";
import { connect } from "@storytree/library";
import { findBinaries, start } from "@storytree/local-postgres";

const desktop = path.resolve("apps/desktop");

export async function throwawayApp(prefix) {
  const home = mkdtempSync(path.join(tmpdir(), prefix));
  process.env.STORYTREE_HOME = home;
  const remove = () => rmSync(home, { recursive: true, force: true });
  try {
    const { APP_OWNER, appHome } = await import("./src/home.ts");
    const journey = openJourney({ home: appHome().dir, appVersion: "0.3.0" });
    try { journey.choose(false); } finally { journey.close(); }
    const seeded = async (work) => {
      const postgres = await start({ dataDir: appHome().pgdata, owner: APP_OWNER, bin: findBinaries({ resolveFrom: desktop }) });
      try {
        const storytree = await connect({ url: postgres.url });
        try {
          return await work(storytree, postgres.url);
        } finally {
          await storytree.close();
        }
      } finally {
        await postgres.stop();
      }
    };
    return { home, pgdata: appHome().pgdata, seeded, remove };
  } catch (error) {
    remove();
    throw error;
  }
}

export function startApp(args, options) {
  const electron = createRequire(path.join(desktop, "package.json"))("electron");
  const software = ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
  return spawn(electron, [desktop, ...args, "--no-sandbox", ...software], options);
}
