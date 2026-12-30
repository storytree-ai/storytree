import { HOME } from "./watch-github.mjs";

function lagLine(lag) {
  if (!(lag?.count > 0)) return "";
  const newest = lag.subjects.slice(-10).reverse();
  const rest = lag.count - newest.length;
  return `\nIts branch is ${lag.count} commit${lag.count === 1 ? "" : "s"} behind main, lacking (newest first): ${newest.map((one) => `"${one}"`).join(", ")}${rest > 0 ? `, and ${rest} more` : ""}.`;
}

function commandsOf(project) {
  if (!project) return { follow: "its AGENTS.md as the session-orchestrator", storytree: "pnpm storytree", watch: "node packages/agent-pool/src/watch.mjs",
    stale: "merge\n  origin/main, run `pnpm install`, and `pnpm gate`", gate: "`pnpm gate`", tests: "`pnpm gate` and `pnpm test`",
    until: "the PASS / FAIL / NOT RUN table prints" };
  const checks = project.checks?.length ? project.checks.map((check) => `\`${check}\``).join(", ") : "the checks its CI runs, as its CI runs them";
  return { follow: "its own AGENTS.md or CLAUDE.md where it has one", storytree: "storytree", watch: "node {pool}/packages/agent-pool/src/watch.mjs",
    stale: `merge\n  origin/main and run ${project.name}'s checks, in order: ${checks}`, gate: `${project.name}'s checks`, tests: `${project.name}'s checks`, until: "each one ends" };
}

function securitySteps({ pr, increment, checks, closed, project, use }) {
  const scans = checks.filter((check) => check !== "secret-check");
  return `- This red is a security check (${checks.join(", ")}). A fix session's commits and pull request are public, so no alert text,
  flagged line or matched value goes into any commit message, pull request text or comment, or anything else that leaves the box:
  say only that a security check's finding was fixed. Suspect a stale branch first: ${use.stale}.${scans.length ? `
- Code scanning (${scans.join(", ")}): read its open alerts signed in,
  \`gh api "repos/${project?.repo ?? HOME}/code-scanning/alerts?ref=refs/pull/${pr}/merge&state=open"\`, and fix the code each one flags
  so the pattern is gone; never dismiss an alert. See ${use.gate} green and push.
  When GitHub refuses that read (403), or lists no alert because only the merge queue's full scan found it, reproduce it on
  the box, in a new folder outside the worktree:
  \`curl -fsSL https://github.com/github/codeql-action/releases/latest/download/codeql-bundle-linux64.tar.gz | tar -xzf - -C <folder>\`
  \`<folder>/codeql/codeql database create <folder>/db --language=javascript-typescript --build-mode=none --source-root=<a package the pull request changes>\`
  \`<folder>/codeql/codeql database analyze <folder>/db javascript-code-scanning.qls --format=csv --output=<folder>/alerts.csv\`
  Each CSV row names the rule, file and line. A result the same scan of origin/main also gives is not this red; if the changed
  packages show nothing new, scan the packages that use them, and the whole checkout last (over ten minutes). For a red in
  workflows or C code use --language=actions with actions-code-scanning.qls, or c-cpp with cpp-code-scanning.qls.` : ""}${checks.includes("secret-check") ? `
- Secret check: run \`pnpm check:secrets\` in the worktree, which names only the file and the kind of each hit, and judge each by them.
  A plain test fixture or made-up sample: reshape it so it no longer matches (build it from parts, or give it another shape),
  never by editing .github/secret-check-exemptions.txt; see ${use.gate} green and push.
  One that may be a real credential: change nothing and push nothing. Raise one question on ${increment}'s arc${closed ? "" : ` holding ${increment}`},
  naming only PR #${pr} and the check secret-check, so the owner rotates the key; record it with
  \`${use.watch} verdict ${pr} owner --summary "a secret-check hit may be a real credential" --question <question>\`, close out and end.` : ""}
- Once you have fixed it, before handing back, leave the owner a retro: file a friction report (\`${use.storytree} friction new --increment ${increment}\`)
  on the mistake behind it; queue the local check for the pattern as an increment on storytree's linter arc arc_7605fd815da9, a rule
  in storytree's local lint plugin, run by Oxlint (ADR-1378), or a setting on a rule already there
  (\`${use.storytree} arc increment new --project storytree --arc arc_7605fd815da9 --title <t> --objective <o> --body <text> --capabilities a,b\`,
  or \`--none-needed <reason>\` in place of \`--capabilities\`: as storytree's rules require, an explorer subagent on Sonnet makes that
  capability prediction from the increment's text (ADR-1528 D3)); and leave him an FYI (\`${use.storytree} fyi new --increment ${increment} --about "${project?.repo ?? HOME}#${pr}" --reason broken --title ... --what ...\`):
  what the alert was, what leaked (or that nothing did), the mistake behind it, and the increment you queued. Raise no question for it.
  The library is private, so these may name the alert.`;
}

export function fixBrief({ pr, increment, why, logs, n, limit, keepOpen, closed, review, lag, project, security }) {
  const handBack = `${pr} ${increment}${keepOpen ? " --keep-open" : ""}`;
  const use = commandsOf(project);
  return `# Fix session ${review ? `${n}, after an independent review` : `${n} of ${limit}`}: pull request #${pr} (${increment}) is red

The pool's watcher started you: a session opened PR #${pr} for ${increment}, saw its gate green and handed it over,
and it has since gone red: ${why}.${logs.length ? `\nThe failing runs: ${logs.join(", ")}.` : ""}${lagLine(lag)}${review
    ? `\nAfter ${limit} fix sessions an independent review session read it and judged it a bug in the pull request that a session can fix: ${review}`
    : ""}

Your job is that pull request and nothing else. Work from {checkout} and follow ${use.follow}.
- Find the PR's branch (\`gh pr view ${pr} --json headRefName\`) and a worktree on it (\`git worktree list\`), or add one for it
  under .claude/worktrees, and ${closed
    ? `work there without claiming the increment: ${increment} already closed on an earlier pull request, so claim only the capabilities you edit.`
    : `claim the increment there: \`${use.storytree} workspace attach ${increment} --folder <worktree> --reason "fix PR #${pr}"\`.`}
  The claims are held for PR #${pr} until it merges; working on its branch, you take them over (ADR-1529 D5).
${security ? securitySteps({ pr, increment, checks: security, closed, project, use })
    : `- Read the failing log (\`gh run view <run> --log-failed\`, or \`gh pr checks ${pr}\`). Suspect a stale branch first: ${use.stale}. Then fix what is really broken, see ${use.gate} green and push.`}
  Never force-push, squash or \`gh pr merge\`. Before every push, read \`gh pr view ${pr} --json state\`: once it is not OPEN
  (merged through the queue, or closed), push nothing, close out and end, since a push would re-create its deleted branch.
- You exit when you end a turn: a session that ends its turn to wait exits at once, and its uncommitted work is stranded.
  So run ${use.tests} in the foreground and stay in the turn until ${use.until},
  however long the run queues behind another lane's; this overrides the general guidance to run them in the background.
  A run already in the background is polled inside the same turn, never waited for by ending the turn.
- Hand it back: \`${use.watch} hand ${handBack}\`, then
  \`${use.storytree} session close-out --safe yes --why "PR #${pr} fixed and handed back to the watcher"\`, and end.
- If a claim you need is refused (another session holds the increment or a capability), leave the branch alone: hand it back
  with \`${use.watch} hand ${handBack} --refused --holder <session>\`, where <session> is the
  session id the refusal names ("held by … session <id>"), close out and end. A refused session does not count against
  the limit, and the watcher starts the next one once that session holds no claim.
- If it needs the owner (a decision, a sign-in, a spend), first read the questions still open on the arc (\`${use.storytree} question list --arc <arc>\`):
  raise nothing when one already asks the same choice. Otherwise raise the question on the increment's arc${closed ? "" : " holding the increment"},
  naming any question it replaces with \`--replaces <question>\`. Then record the question raised or found with
  \`${use.watch} verdict ${pr} owner --summary "<why>" --question <question>\`, so the watcher starts no further session on PR #${pr}, close out and end.
`;
}

export function reviewBrief({ pr, increment, why, logs, fixLogs, n, cap, closed, project }) {
  const use = commandsOf(project);
  const verdict = `${use.watch} verdict ${pr}`;
  return `# Review session (session ${n} of at most ${cap}): pull request #${pr} (${increment}) is still red after its fix sessions

The pool's watcher started you. PR #${pr} for ${increment} has gone red again after its fix sessions: ${why}.
${logs.length ? `The failing runs: ${logs.join(", ")}.\n` : ""}The fix sessions' logs: ${fixLogs.join(", ") || "none"}.

You are an independent reviewer, not a fixer: you did not write this pull request or its fixes, and you do not change its
branch. Work from {checkout}. Read the failing runs (\`gh run view <run> --log-failed\`, \`gh pr checks ${pr}\`),
the fix sessions' logs and the pull request's diff (\`gh pr diff ${pr}\`), and decide exactly ONE verdict:
- flake: the failure is random, and another try may pass. \`${verdict} flake --summary "<why>"\`
- elsewhere: a slow or flaky test the pull request does not own fails it. Queue that test's one investigation, or add this
  flake to the open one (ADR-1352), never loosening the test inside this pull request:
  \`${use.storytree} health investigate --test "<title>" --unit <packages/x> --seen "PR #${pr} at <head>" --evidence "<what failed, with the run>" --found "<how this review found it>" --increment ${increment}\`,
  then \`${verdict} elsewhere --summary "<why>" --queued <the investigation it names>\`. A plugin's unit is factory/plugins/<name>.
- fix: a bug in the pull request that a session can fix. \`${verdict} fix --summary "<what is broken and where>"\`; your
  summary is the next fix session's brief.
- owner: only the owner can unblock it (a decision, access, a spend). Raise the question on ${increment}'s arc${closed ? "" : `, holding it
  (\`${use.storytree} question new --arc <arc> … --hold ${increment}\`)`}, written so he can answer it cold, then
  \`${verdict} owner --summary "<why>" --question <question>\`
The watcher acts on the verdict you record; record it once, then \`${use.storytree} session close-out --safe yes --why "verdict on PR #${pr} recorded"\` and end.
`;
}
