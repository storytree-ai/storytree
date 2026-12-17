import { fileURLToPath } from "node:url";

import { journeyQueryKey, readJourneyAggregates } from "../journey-events/aggregate.js";

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const args = process.argv.slice(2);
  const take = (flag: string) => { const at = args.indexOf(flag); return at < 0 ? undefined : args.splice(at, 2)[1]; };
  const projectId = take("--project") ?? process.env.POSTHOG_PROJECT_ID ?? "";
  const days = take("--days");
  try {
    const result = await readJourneyAggregates({ projectId, queryKey: await journeyQueryKey(), installIds: args, ...(days ? { days: Number(days) } : {}) });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
