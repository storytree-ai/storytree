import { pathToFileURL } from "node:url";

import { pluginFolder } from "@storytree/plugin-loader";
import { factoryFolder, readStandIns } from "@storytree/project-and-caller";

import { main, stop } from "../test-run/check-own-health.mjs";
import { factoryArgument } from "../test-run/factory-run.mjs";

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.once("SIGINT", () => {
    console.error("\ncheck: interrupted; stopping Postgres");
    void stop().finally(() => process.exit(130));
  });
  const standIns = readStandIns();
  main({ factory: factoryArgument(process.argv.slice(2), () => factoryFolder().folder), loadedFrom: (plugin) => pluginFolder(standIns, plugin) }).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`\ncheck: ${error.stack ?? error.message}`);
      process.exitCode = 1;
    },
  );
}
