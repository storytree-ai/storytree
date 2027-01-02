import { RUNNER } from "./pool-config.mjs";

export const WATCH_CODE = ["watch.mjs", "watch-code.mjs", "watch-handoffs.mjs", "replaced-runs.mjs", "release-watch.mjs", "security-brief.mjs", "code-scan.mjs", "exemptions-watch.mjs", "node-watch.mjs", "queue.mjs", "pace.mjs", "runner.mjs", "engine.mjs", "kimi.mjs", "scope.mjs", "pool-config.mjs", "no-workflow.mjs", "noticeboard.mjs", "owner-verdict.mjs", "manager-wake.mjs", "read-failures.mjs", "merge-queue.mjs", "flake-retry.mjs", "claim-chains.mjs", "github-app.mjs", "app-token.mjs", "feed.mjs", "lane-session.mjs", "command.mjs", "recovery.mjs", "rate-limit.mjs"]
  .map((name) => `${RUNNER}/${name}`)
  .concat(["base-dev-loop/src/import-graph.mjs", "base-dev-loop/src/source-text.mjs", "base-dev-loop/src/test-scope.mjs", "claude-code-mod/src/index.mjs", "file-replacement/src/index.ts", "file-replacement/src/rename-into-place.ts"]
    .map((path) => `../packages/${path}`), "plugins/session-manager/src/wakes.mjs");
