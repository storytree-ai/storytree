import type { VerbFamily } from "@storytree/library/verbs";

import { checksVerbs } from "./checks/verbs.js";
import { graduationVerbs } from "./graduation/verbs.js";
import { ledgerVerbs } from "./ledger/verbs.js";
import { mutationVerbs } from "./mutation/verbs.js";
import { loopVerbs } from "./review/loop-verbs.js";
import { reviewVerbs } from "./review/verbs.js";
import type { QualityVerbContext } from "./verb-parts.js";

export const QUALITY_FAMILIES: readonly VerbFamily<QualityVerbContext>[] = [{
  name: "quality",
  summary: "the quality control checks, the QA ledger, the reviewer's loop (brief, take, answer, standing), graduating a check and a survivor's kill run",
  order: 10,
  verbs: [...checksVerbs, ...ledgerVerbs, ...reviewVerbs, ...loopVerbs, ...graduationVerbs, ...mutationVerbs],
}];
