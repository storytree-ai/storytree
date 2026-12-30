export function securitySteps({ pr, increment, checks, closed, repo, use }) {
  const scans = checks.filter((check) => check !== "secret-check");
  return `- This red is a security check (${checks.join(", ")}). A fix session's commits and pull request are public, so no alert text,
  flagged line or matched value goes into any commit message, pull request text or comment, or anything else that leaves the box:
  say only that a security check's finding was fixed. Suspect a stale branch first: ${use.stale}.${scans.length ? `
- Code scanning (${scans.join(", ")}): read its open alerts signed in,
  \`gh api "repos/${repo}/code-scanning/alerts?ref=refs/pull/${pr}/merge&state=open"\`, and fix the code each one flags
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
  capability prediction from the increment's text (ADR-1528 D3)); and leave him an FYI (\`${use.storytree} fyi new --increment ${increment} --about "${repo}#${pr}" --reason broken --title ... --what ...\`):
  what the alert was, what leaked (or that nothing did), the mistake behind it, and the increment you queued. Raise no question for it.
  The library is private, so these may name the alert.`;
}
