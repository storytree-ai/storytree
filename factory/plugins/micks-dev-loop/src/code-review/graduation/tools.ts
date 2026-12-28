import { z } from "zod";

import { checks, checksText } from "../checks/checks.js";
import { AGENT_WRITES, type DefineTool } from "../tools.js";
import { graduate, strike } from "./graduation.js";

export function graduationTools(define: DefineTool): void {
  define("graduate_check", "Record that a part of a quality control check, or with whole all of it, is now enforced by a deterministic check in Architecture checks, on trial beside the reviewer until the owner strikes it; or, with strike, the owner's strike of a part on trial: it leaves the reviewer, and a check graduated whole leaves the review brief once every part is struck.", z.object({
    check: z.string().min(1).describe("The check that graduates"),
    part: z.string().min(1).describe("The part of the check Architecture checks now enforces"),
    enforced_by: z.string().min(1).optional().describe("The graduated check in Architecture checks that enforces it; not given with strike"),
    whole: z.boolean().optional().describe("True when the part is all of the check, so it leaves the review brief once struck"),
    arc: z.string().min(1).optional().describe("The arc an increment is parked on when the part leaks past its check on trial"),
    strike: z.boolean().optional().describe("True for the owner's strike of the part, on trial, off the review brief"),
  }), async ({ check, part, enforced_by, whole, arc, strike: striking }, { library }) => {
    if (striking) {
      if (enforced_by !== undefined || whole || arc !== undefined) throw new Error("A strike names only the check and its part on trial.");
      await strike(library, check, part);
    } else {
      if (enforced_by === undefined) throw new Error("Name the graduated check in Architecture checks that enforces the part, as enforced_by.");
      await graduate(library, check, { part, enforcedBy: enforced_by, ...(whole ? { whole: true as const } : {}), ...(arc === undefined ? {} : { arc }) });
    }
    const reading = (await checks(library)).filter(({ id }) => id === check);
    const done = striking ? `Struck "${part}" of ${check} off the review brief.` : `Graduated ${whole ? "all" : "part"} of ${check}, on trial beside the reviewer.`;
    return { text: `${done}\n${checksText(reading)}`, data: { check: reading[0] } };
  }, AGENT_WRITES);
}
