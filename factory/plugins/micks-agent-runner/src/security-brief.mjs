export function securitySteps({ pr, increment, checks, closed, repo, use }) {
  const scans = checks.filter((check) => check !== "secret-check");
  return `- This red is a security check (${checks.join(", ")}). A fix session's commits and pull request are public, so no alert text,
  flagged line or matched value goes into any commit message, pull request text or comment, or anything else that leaves the box:
  say only that a security check's finding was fixed. Suspect a stale branch first: ${use.stale}.${scans.length ? `
- Code scanning (${scans.join(", ")}): read its open alerts signed in,
  \`gh api "repos/${repo}/code-scanning/alerts?ref=refs/pull/${pr}/merge&state=open"\`, and fix the code each one flags
  so the pattern is gone; never dismiss an alert. See ${use.gate} green and push.` : ""}${checks.includes("secret-check") ? `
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
  capability prediction from the increment's text (ADR-1528 D3)); and leave him an FYI (\`${use.storytree} fyi new --increment ${increment} --about "${repo}#${pr}" --reason broken --title ... --what ...\`):
  what the alert was, what leaked (or that nothing did), the mistake behind it, and the increment you queued. Raise no question for it.
  The library is private, so these may name the alert.`;
}
