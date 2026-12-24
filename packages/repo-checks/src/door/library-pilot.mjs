import { main } from "../library-pilot/library-pilot.mjs";
import { startedDirectly } from "./started-directly.mjs";

if (startedDirectly(import.meta.url)) {
  import("tsx/esm/api").then(({ register }) => register()).then(() => main(process.argv.slice(2))).then(
    (result) => console.log(JSON.stringify(result, null, 2)),
    (error) => console.log(JSON.stringify({ error: String(error?.message ?? error) })),
  );
}
