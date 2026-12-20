import { pathToFileURL } from "node:url";

import { main } from "../library-pilot/library-pilot.mjs";

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  import("tsx/esm/api").then(({ register }) => register()).then(() => main(process.argv.slice(2))).then(
    (result) => console.log(JSON.stringify(result, null, 2)),
    (error) => console.log(JSON.stringify({ error: String(error?.message ?? error) })),
  );
}
