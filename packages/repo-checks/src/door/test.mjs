import { fileURLToPath } from "node:url";

import { contributedHold } from "@storytree/base-dev-loop";
import { testCommand } from "@storytree/base-dev-loop/test";

import { fromFolder } from "../package-folder/from-folder.mjs";
import { startedDirectly } from "./started-directly.mjs";

const root = fileURLToPath(new URL("../../../..", import.meta.url));

export { fromFolder };

export const HARNESS = "packages/repo-checks/src/door/test.mjs";

export const ALONE = ["packages/map-renderer/src/map/desktop-renderer-smoke.test.ts", "packages/sessions-list/src/view/row-detail-smoke.test.ts",
  "packages/knowledge-core/src/traversal-smoke.test.ts", "apps/desktop/src/renderer/named-surfaces.test.ts",
  "packages/session-management/src/hooks/hooks-recording.test.ts", "apps/desktop/src/renderer/left-rail.test.ts",
  "factory/plugins/micks-dev-loop/src/code-review/review/review.test.ts", "factory/plugins/micks-dev-loop/src/code-review/mutation/reach.test.ts",
  "factory/plugins/micks-dev-loop/src/code-review/mutation/test-run.test.ts", "factory/plugins/micks-dev-loop/src/code-review/mutation/slot-wait.test.ts",
  "factory/plugins/micks-dev-loop/src/code-review/mutation/brief-report.test.ts", "factory/plugins/micks-dev-loop/src/code-review/mutation/edited.test.ts",
  "factory/plugins/micks-dev-loop/src/code-review/mutation/kill.test.ts", "factory/plugins/micks-dev-loop/src/code-review/mutation/kill-named-break.test.ts",
  "factory/plugins/micks-dev-loop/src/code-review/mutation/kill-increment.test.ts", "factory/plugins/micks-dev-loop/src/code-review/mutation/kill-answer.test.ts",
  "factory/plugins/micks-dev-loop/src/code-review/mutation/probe.test.ts", "factory/plugins/micks-dev-loop/src/code-review/mutation/probe-copied.test.ts",
  "factory/plugins/micks-dev-loop/src/desktop-lag.test.mjs", "factory/plugins/micks-dev-loop/src/code-review/weakening/weakening.test.ts"];

export async function storytreeTest(argv = process.argv.slice(2)) {
  const { browserTestCommand } = await import("@storytree/browser-pictures/runner");
  testCommand({ argv: fromFolder(argv, { root, cwd: process.env.INIT_CWD ?? process.cwd() }), root, hold: contributedHold({ root }), harness: HARNESS, alone: ALONE, browser: browserTestCommand });
}

if (startedDirectly(import.meta.url)) storytreeTest();
