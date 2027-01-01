import anchoredGithubRemote from "./anchored-github-remote.mjs";
import anchoredProcessMatch from "./anchored-process-match.mjs";
import diffFollowsRenames from "./diff-follows-renames.mjs";
import ghNumberNamesRepo from "./gh-number-names-repo.mjs";
import gitEndOfOptions from "./git-end-of-options.mjs";
import hostPlatformUnderGiven from "./host-platform-under-given.mjs";
import noCmdStandInOnPath from "./no-cmd-stand-in-on-path.mjs";
import noComments from "./no-comments.mjs";
import noConstantLeaseKey from "./no-constant-lease-key.mjs";
import noEnDashOnlyRange from "./no-en-dash-only-range.mjs";
import noFileUrlPathname from "./no-file-url-pathname.mjs";
import noFirstOnlySanitize from "./no-first-only-sanitize.mjs";
import noHappyDomEqual from "./no-happy-dom-equal.mjs";
import noHelperDeclaredTest from "./no-helper-declared-test.mjs";
import noLostListEntry from "./no-lost-list-entry.mjs";
import noNonExcludingLock from "./no-non-excluding-lock.mjs";
import noOneCharacterEscape from "./no-one-character-escape.mjs";
import noPartialEscape from "./no-partial-escape.mjs";
import noPartialRegexpEscape from "./no-partial-regexp-escape.mjs";
import noPolynomialPrefixRegex from "./no-polynomial-prefix-regex.mjs";
import noSentenceReadback from "./no-sentence-readback.mjs";
import noSilentDerivedFolder from "./no-silent-derived-folder.mjs";
import noSingleTryRename from "./no-single-try-rename.mjs";
import noStoredListSpread from "./no-stored-list-spread.mjs";
import noSwallowedAssert from "./no-swallowed-assert.mjs";
import noTagStrip from "./no-tag-strip.mjs";
import noUnboundedStdinRead from "./no-unbounded-stdin-read.mjs";
import noUnboundedSyncKill from "./no-unbounded-sync-kill.mjs";
import noUnawaitedRelease from "./no-unawaited-release.mjs";
import linuxOnlyTestSkips from "./linux-only-test-skips.mjs";
import noUnscopedPgStatActivity from "./no-unscoped-pg-stat-activity.mjs";
import noRewrittenLeaseTeardown from "./no-rewritten-lease-teardown.mjs";
import noUnguardedBatchFetch from "./no-unguarded-batch-fetch.mjs";
import noUnguardedListExtend from "./no-unguarded-list-extend.mjs";
import noWholeListProcessMock from "./no-whole-list-process-mock.mjs";
import numberedTestAsserts from "./numbered-test-asserts.mjs";
import oneFormCommandLine from "./one-form-command-line.mjs";
import pollSaysOutageOnce from "./poll-says-outage-once.mjs";
import posixCommands from "./posix-commands.mjs";
import redJobsLeaveOutFollowers from "./red-jobs-leave-out-followers.mjs";
import remoteCacheDomain from "./remote-cache-domain.mjs";
import sketchBundleNames from "./sketch-bundle-names.mjs";
import writeNamesPlace from "./write-names-place.mjs";

export default {
  meta: { name: "storytree" },
  rules: {
    "no-comments": noComments,
    "no-tag-strip": noTagStrip,
    "no-first-only-sanitize": noFirstOnlySanitize,
    "no-partial-escape": noPartialEscape,
    "no-partial-regexp-escape": noPartialRegexpEscape,
    "no-one-character-escape": noOneCharacterEscape,
    "git-end-of-options": gitEndOfOptions,
    "no-happy-dom-equal": noHappyDomEqual,
    "numbered-test-asserts": numberedTestAsserts,
    "no-swallowed-assert": noSwallowedAssert,
    "posix-commands": posixCommands,
    "sketch-bundle-names": sketchBundleNames,
    "no-unguarded-batch-fetch": noUnguardedBatchFetch,
    "write-names-place": writeNamesPlace,
    "remote-cache-domain": remoteCacheDomain,
    "anchored-process-match": anchoredProcessMatch,
    "anchored-github-remote": anchoredGithubRemote,
    "poll-says-outage-once": pollSaysOutageOnce,
    "no-silent-derived-folder": noSilentDerivedFolder,
    "host-platform-under-given": hostPlatformUnderGiven,
    "one-form-command-line": oneFormCommandLine,
    "gh-number-names-repo": ghNumberNamesRepo,
    "diff-follows-renames": diffFollowsRenames,
    "no-sentence-readback": noSentenceReadback,
    "no-unbounded-stdin-read": noUnboundedStdinRead,
    "no-unbounded-sync-kill": noUnboundedSyncKill,
    "no-unawaited-release": noUnawaitedRelease,
    "no-whole-list-process-mock": noWholeListProcessMock,
    "no-non-excluding-lock": noNonExcludingLock,
    "no-file-url-pathname": noFileUrlPathname,
    "no-polynomial-prefix-regex": noPolynomialPrefixRegex,
    "no-unscoped-pg-stat-activity": noUnscopedPgStatActivity,
    "no-rewritten-lease-teardown": noRewrittenLeaseTeardown,
    "linux-only-test-skips": linuxOnlyTestSkips,
    "no-cmd-stand-in-on-path": noCmdStandInOnPath,
    "no-constant-lease-key": noConstantLeaseKey,
    "no-en-dash-only-range": noEnDashOnlyRange,
    "no-unguarded-list-extend": noUnguardedListExtend,
    "no-single-try-rename": noSingleTryRename,
    "no-stored-list-spread": noStoredListSpread,
    "red-jobs-leave-out-followers": redJobsLeaveOutFollowers,
    "no-lost-list-entry": noLostListEntry,
    "no-helper-declared-test": noHelperDeclaredTest,
  },
};
