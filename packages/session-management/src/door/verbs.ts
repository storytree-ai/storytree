import type { Verb, VerbFamily, VerbInputs } from "@storytree/library/verbs";

import { rememberClosedOut } from "../hooks/index.js";
import { SESSION_FAMILIES as SESSIONS_FAMILIES, SESSION_VERBS as SESSIONS_VERBS, type SessionVerbContext } from "../sessions/verbs.js";

export * from "../sessions/verbs.js";

export const SESSION_VERBS: readonly Verb<VerbInputs, SessionVerbContext>[] = SESSIONS_VERBS.map((one) =>
  "name" in one.command && one.command.name === "close-out"
    ? {
        ...one,
        async act(inputs, context, words) {
          const answer = await one.act(inputs, context, words);
          rememberClosedOut(context.session);
          return answer;
        },
      }
    : one,
);

export const SESSION_FAMILIES: readonly VerbFamily<SessionVerbContext>[] = SESSIONS_FAMILIES.map((family) =>
  family.verbs === SESSIONS_VERBS ? { ...family, verbs: SESSION_VERBS } : family,
);
