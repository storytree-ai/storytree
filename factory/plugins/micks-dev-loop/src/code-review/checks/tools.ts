import { z } from "zod";

import { AGENT, type DefineTool } from "../tools.js";
import { checks, checksText } from "./checks.js";

export function checksTools(define: DefineTool): void {
  define("quality_checks", "Read every live quality control check: the yes-or-no question a reviewer answers about a finished change, and the principle or guardrail notes it enforces.", z.object({}), async (_args, { library }) => {
    const reading = await checks(library);
    return { text: checksText(reading), data: { checks: reading } };
  }, AGENT);
}
