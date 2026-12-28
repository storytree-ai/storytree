import { readOptional } from "./engine.mjs";

export async function newestSevenDayEvent(log) {
  const lines = (await readOptional(log)).split("\n");
  for (const line of lines.reverse()) {
    if (!line.includes('"rate_limit_event"')) continue;
    try {
      const event = JSON.parse(line);
      const week = event?.type === "rate_limit_event" && event.rate_limit_info?.unifiedWindows?.seven_day;
      if (week && typeof week === "object") return event;
    } catch {}
  }
}

export async function recordRateLimit(event, { machine }) {
  const { locateLibrary } = await import("@storytree/project-and-caller");
  const { connect } = await import("@storytree/library");
  const { planUsageStore, recordClaudeRateLimitEvent } = await import("@storytree/plan-usage");
  const where = locateLibrary();
  if (!where.found) throw new Error(where.message);
  const library = await connect(where.connect);
  try { await recordClaudeRateLimitEvent(await planUsageStore(library), event, { machine }); }
  finally { await library.close(); }
}
