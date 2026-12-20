import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

import { removeTemp } from "@storytree/test-waits";

import { installPushHook } from "@storytree/base-dev-loop/provision-worktree";
import { checkPush, machineSecrets } from "./push-check.mjs";

const script = fileURLToPath(new URL("../door/push-check.mjs", import.meta.url));
const ZEROS = "0".repeat(40);
const utf16 = (text) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]);
const pieces = (value) => Array.from({ length: value.length - 5 }, (_, at) => value.slice(at, at + 6));

function machine(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "push-check-"));
  t.after(() => removeTemp(dir));
  const home = path.join(dir, "home");
  const lane = randomBytes(24).toString("hex");
  const github = randomBytes(20).toString("base64url");
  mkdirSync(path.join(home, ".storytree"), { recursive: true });
  writeFileSync(path.join(home, ".storytree", "secrets.json"), JSON.stringify({ LANE_LOGIN_TOKEN: lane, name: "not a secret value at all" }));
  mkdirSync(path.join(home, ".config", "gh"), { recursive: true });
  writeFileSync(path.join(home, ".config", "gh", "hosts.yml"), `github.com:\n    oauth_token: ${github}\n    git_protocol: https\n`);
  const pg = randomBytes(16).toString("hex");
  writeFileSync(path.join(home, ".pgpass"), `# host:port:database:user:a-comment-not-a-password\n\nbox:5432:library:me:${pg}\n`);
  const root = path.join(dir, "repo");
  const remote = path.join(dir, "remote.git");
  execFileSync("git", ["init", "-q", "--bare", remote]);
  mkdirSync(root);
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "t");
  git("config", "user.email", "t@example.com");
  git("remote", "add", "origin", remote);
  writeFileSync(path.join(root, "readme.md"), "a project\n");
  git("add", ".");
  git("commit", "-q", "-m", "main");
  git("push", "-q", "--no-verify", "origin", "main");
  return { dir, home, root, git, lane, github };
}

test("1.6 · the push check refuses a push whose commits add a credential this machine holds, even inside gzip, UTF-16 or a damaged archive, naming the file and kind but no part of the value, and passes a push without one", (t) => {
  const { home, root, git, lane, github } = machine(t);
  assert.deepEqual(machineSecrets({ home }).map(({ what }) => what).sort(), ["a Postgres password (~/.pgpass)", "storytree's lane login (~/.storytree/secrets.json)", "the GitHub command line's token (~/.config/gh/hosts.yml)"], "a .pgpass comment or blank line holds no password");
  git("checkout", "-q", "-b", "leaky");
  mkdirSync(path.join(root, "evidence"));
  writeFileSync(path.join(root, "evidence", "run.json.gz"), gzipSync(JSON.stringify({ env: { TOKEN: lane } })));
  git("add", ".");
  git("commit", "-q", "-m", "one");
  writeFileSync(path.join(root, "evidence", "log.txt"), utf16(`signed in with ${github}\n`));
  writeFileSync(path.join(root, "evidence", "cut.gz"), Buffer.concat([Buffer.from([0x1f, 0x8b]), Buffer.from(` ${github} `)]));
  git("add", ".");
  git("commit", "-q", "-m", "two");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/leaky ${head} refs/heads/leaky ${ZEROS}\n`, home, error: (line) => said.push(line) }), 1);
  const refusal = said.join("\n");
  assert.match(refusal, /evidence\/run\.json\.gz \(commit \w+\) adds the value of storytree's lane login \(~\/\.storytree\/secrets\.json\)/);
  assert.match(refusal, /evidence\/log\.txt \(commit \w+\) adds the value of the GitHub command line's token \(~\/\.config\/gh\/hosts\.yml\)/);
  assert.match(refusal, /evidence\/cut\.gz \(commit \w+\) adds the value of the GitHub command line's token/, "a damaged archive is still searched");
  for (const piece of [...pieces(lane), ...pieces(github)]) assert.ok(!refusal.includes(piece), "the refusal holds no part of a value");

  git("checkout", "-q", "main");
  git("checkout", "-q", "-b", "clean");
  writeFileSync(path.join(root, "notes.md"), "nothing secret here\n");
  git("add", ".");
  git("commit", "-q", "-m", "clean");
  const clean = git("rev-parse", "HEAD").trim();
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/clean ${clean} refs/heads/clean ${ZEROS}\n`, home, error: (line) => said.push(line) }), 0);
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/leaky ${ZEROS} refs/heads/leaky ${head}\n`, home }), 0, "deleting a branch pushes no text");
});

function push(root, home, ...args) {
  return new Promise((resolve) => {
    execFile("git", ["push", "--", ...args], { cwd: root, encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } }, (error, stdout, stderr) => resolve({ status: error ? 1 : 0, stderr }));
  });
}

test("1.6 · a git push through the installed hook is refused when it adds a machine credential, without the value, and goes through when it adds none", async (t) => {
  const { home, root, git, lane } = machine(t);
  assert.match(installPushHook({ root, fallback: script }), /push check installed/);
  git("checkout", "-q", "-b", "leaky");
  writeFileSync(path.join(root, "config.txt"), `token=${lane}\n`);
  git("add", ".");
  git("commit", "-q", "-m", "leak");
  const refused = await push(root, home, "origin", "leaky");
  assert.equal(refused.status, 1, refused.stderr);
  assert.match(refused.stderr, /config\.txt \(commit \w+\) adds the value of storytree's lane login/);
  for (const piece of pieces(lane)) assert.ok(!refused.stderr.includes(piece), "the refusal holds no part of the value");
  assert.equal(git("ls-remote", "origin", "leaky").trim(), "", "nothing reached the remote");
  git("checkout", "-q", "main");
  writeFileSync(path.join(root, "notes.md"), "words\n");
  git("add", ".");
  git("commit", "-q", "-m", "clean");
  const passed = await push(root, home, "origin", "main");
  assert.equal(passed.status, 0, passed.stderr);
});

test("1.8 · the push check refuses a push whose commits add a tag-removing global replace to a code file, by storytree/no-tag-strip (CodeQL's incomplete multi-character sanitization), naming file, line, commit and rule, with no credential on the machine; a file whose count does not rise passes", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "strips");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "view.ts"), 'export const plain = (html: string): string => html.replace(/<[^>]+>/g, "");\n');
  writeFileSync(path.join(root, "src", "notes.md"), 'html.replace(/<[^>]+>/g, "")\n');
  git("add", ".");
  git("commit", "-q", "-m", "strip");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/strips ${head} refs/heads/strips ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1);
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/view\\.ts:1 \\(commit ${head.slice(0, 10)}\\) storytree/no-tag-strip: `));
  assert.match(refusal, /incomplete-multi-character-sanitization/);
  assert.match(refusal, /\bfold\b[^\n]*\bunpushed commits\b[^\n]*\binto one\b/i, "each unpushed commit is charged for its own text, so the refusal says to fold them into one");
  assert.match(refusal, /git reset --soft/, "the refusal names how to fold them");
  assert.doesNotMatch(refusal, /fix it in a new commit/i, "a fix in a later commit cannot clear the refusal");
  assert.ok(!refusal.includes("notes.md"), "a file that is not code is not read for it");

  git("push", "-q", "--no-verify", "origin", "strips");
  writeFileSync(path.join(root, "src", "view.ts"), 'export const plain = (html: string): string => html.replace(/<[^>]+>/g, "");\nexport const two = 2;\n');
  git("commit", "-q", "-am", "unrelated");
  const next = git("rev-parse", "HEAD").trim();
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/strips ${next} refs/heads/strips ${head}\n`, home, sources: [], error: (line) => said.push(line) }), 0, "the replace was already pushed");
});

test("1.9 · the push check refuses a push whose commits add a partial backslash escape to a code file (PR #724's /\\./g), by storytree/no-partial-escape (CodeQL's incomplete sanitization), naming file, line, commit and rule; the full escape passes", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "escapes");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "at.test.ts"), String.raw`export const at = (stamp: string): RegExp => new RegExp(stamp.replace(/\./g, "\\."));` + "\n");
  writeFileSync(path.join(root, "src", "full.ts"), String.raw`export const full = (text: string): string => text.replace(/[.*+?^$\{}()|[\]\\]/g, "\\$&");`.replace("$\\{", "${") + "\n");
  git("add", ".");
  git("commit", "-q", "-m", "escape");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/escapes ${head} refs/heads/escapes ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1);
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/at\\.test\\.ts:1 \\(commit ${head.slice(0, 10)}\\) storytree/no-partial-escape: `));
  assert.match(refusal, /js\/incomplete-sanitization/);
  assert.ok(!refusal.includes("full.ts"), refusal);
});

test("1.10 · the push check refuses a push whose commits add a one-character string pattern replaced by a backslash-led string (replaceAll(\".\", \"\\\\.\")), by storytree/no-one-character-escape (CodeQL's incomplete sanitization), naming file, line, commit and rule; the full escape passes", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "escapes");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "at.test.ts"), String.raw`export const at = (stamp: string): RegExp => new RegExp(stamp.replaceAll(".", "\\."));` + "\n");
  writeFileSync(path.join(root, "src", "full.ts"), String.raw`export const full = (text: string): string => text.replaceAll("\\", "\\\\").replaceAll(".", "\\.");` + "\n");
  git("add", ".");
  git("commit", "-q", "-m", "escape");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/escapes ${head} refs/heads/escapes ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1);
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/at\\.test\\.ts:1 \\(commit ${head.slice(0, 10)}\\) storytree/no-one-character-escape: `));
  assert.match(refusal, /js\/incomplete-sanitization/);
  assert.ok(!refusal.includes("full.ts"), refusal);
});

test("8.45 · the push check refuses a push whose commits add a first-only replace of a metacharacter (PR #1500's text.replace(\"*\", x)), by storytree/no-first-only-sanitize (CodeQL's incomplete sanitization), naming file, line, commit and rule; replaceAll passes", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "firsts");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "star.test.ts"), String.raw`export const star = (text: string, x: string): string => text.replace("*", x);` + "\n");
  writeFileSync(path.join(root, "src", "all.ts"), String.raw`export const all = (text: string, x: string): string => text.replaceAll("*", x);` + "\n");
  git("add", ".");
  git("commit", "-q", "-m", "first only");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/firsts ${head} refs/heads/firsts ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1);
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/star\\.test\\.ts:1 \\(commit ${head.slice(0, 10)}\\) storytree/no-first-only-sanitize: `));
  assert.match(refusal, /js\/incomplete-sanitization/);
  assert.ok(!refusal.includes("all.ts"), refusal);
});

test("1.17 · the push check refuses a push whose commits add PR #1822's pre-fix github.com remote regex, by storytree/no-polynomial-prefix-regex (CodeQL's polynomial ReDoS), naming file, line, commit and rule; its start-anchored form passes", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "remotes");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "pump.ts"), String.raw`export const remote = (url: string) => /github\.com(?:-[\w.-]+)?[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);` + "\n");
  writeFileSync(path.join(root, "src", "anchored.ts"), String.raw`export const remote = (url: string) => /^(?:git@|https:\/\/)?github\.com(?:-[\w.-]+)?[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);` + "\n");
  git("add", ".");
  git("commit", "-q", "-m", "remote regex");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/remotes ${head} refs/heads/remotes ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1, said.join("\n"));
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/pump\\.ts:1 \\(commit ${head.slice(0, 10)}\\) storytree/no-polynomial-prefix-regex: `));
  assert.ok(!refusal.includes("anchored.ts"), refusal);
});

test("1.8 · a push that names the remote by its URL is checked over the branch's own commits, as a push to origin is: a replace already on a remote-tracking ref passes, one the branch adds is refused by storytree/no-tag-strip", (t) => {
  const { dir, home, root, git } = machine(t);
  const url = path.join(dir, "remote.git");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "view.ts"), 'export const plain = (html: string): string => html.replace(/<[^>]+>/g, "");\n');
  git("add", ".");
  git("commit", "-q", "-m", "an old replace");
  git("push", "-q", "--no-verify", "origin", "main");
  git("checkout", "-q", "-b", "fix");
  writeFileSync(path.join(root, "readme.md"), "a project, fixed\n");
  git("commit", "-q", "-am", "fix");
  const fix = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: url, stdin: `refs/heads/fix ${fix} refs/heads/fix ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 0, said.join("\n"));

  writeFileSync(path.join(root, "src", "edit.ts"), 'export const bare = (html: string): string => html.replace(/<[^>]+>/g, "");\n');
  git("add", ".");
  git("commit", "-q", "-m", "a new replace");
  const added = git("rev-parse", "HEAD").trim();
  assert.equal(checkPush({ root, remote: url, stdin: `refs/heads/fix ${added} refs/heads/fix ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1);
  assert.match(said.join("\n"), new RegExp(`src/edit\\.ts:1 \\(commit ${added.slice(0, 10)}\\) storytree/no-tag-strip: `));
  assert.ok(!said.join("\n").includes("src/view.ts"), "the replace already on main is not the branch's");
});

test("1.8 · a branch already on origin that merges main is checked over its own commits: a replace main added passes, through main's commits and the merge, and one the branch adds is refused by storytree/no-tag-strip", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "lane");
  writeFileSync(path.join(root, "readme.md"), "a project, by a lane\n");
  git("commit", "-q", "-am", "lane");
  const pushed = git("rev-parse", "HEAD").trim();
  git("push", "-q", "--no-verify", "origin", "lane");
  git("checkout", "-q", "main");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "view.ts"), 'export const plain = (html: string): string => html.replace(/<[^>]+>/g, "");\n');
  git("add", ".");
  git("commit", "-q", "-m", "main's replace");
  git("push", "-q", "--no-verify", "origin", "main");
  git("checkout", "-q", "lane");
  git("merge", "-q", "--no-ff", "-m", "merge main", "main");
  const merged = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/lane ${merged} refs/heads/lane ${pushed}\n`, home, sources: [], error: (line) => said.push(line) }), 0, said.join("\n"));

  writeFileSync(path.join(root, "src", "edit.ts"), 'export const bare = (html: string): string => html.replace(/<[^>]+>/g, "");\n');
  git("add", ".");
  git("commit", "-q", "-m", "the lane's replace");
  const added = git("rev-parse", "HEAD").trim();
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/lane ${added} refs/heads/lane ${pushed}\n`, home, sources: [], error: (line) => said.push(line) }), 1);
  assert.match(said.join("\n"), new RegExp(`src/edit\\.ts:1 \\(commit ${added.slice(0, 10)}\\) storytree/no-tag-strip: `));
  assert.ok(!said.join("\n").includes("src/view.ts"), said.join("\n"));
});

test("1.11 · the push check refuses a push whose commits add a git call passing an input-built argument after a remote subcommand with no -- before it (PR #988's clone), by storytree/git-end-of-options (CodeQL's second-order command-line injection), naming file, line, commit and rule; the call with -- passes", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "clones");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "clone.ts"), 'import { execFileSync } from "node:child_process";\nexport const cloned = (url: string, dir: string) => execFileSync("git", ["clone", "--depth", "1", url, dir]);\n');
  writeFileSync(path.join(root, "src", "ended.ts"), 'import { execFileSync } from "node:child_process";\nexport const cloned = (url: string, dir: string) => execFileSync("git", ["clone", "--depth", "1", "--", url, dir]);\n');
  git("add", ".");
  git("commit", "-q", "-m", "clone");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/clones ${head} refs/heads/clones ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1);
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/clone\\.ts:2 \\(commit ${head.slice(0, 10)}\\) storytree/git-end-of-options: `));
  assert.match(refusal, /js\/second-order-command-line-injection/);
  assert.ok(!refusal.includes("ended.ts"), refusal);
});

test("1.12 · the push check refuses a push whose commits add PR #989's churn.ts regex /^(.*)\\{(.*) => (.*)\\}(.*)$/ to a code file, by regexp/no-super-linear-backtracking (CodeQL's polynomial ReDoS), naming file, line, commit and rule; the regex rewritten as /^([^{]*)\\{([^}]*)\\}$/ passes, and the same slow regex in a minified bundle (*.min.js, *-min.js) is not read for it", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "renames");
  mkdirSync(path.join(root, "src"));
  mkdirSync(path.join(root, "vendor"));
  writeFileSync(path.join(root, "src", "churn.ts"), 'export const arrow = " => ";\n' + String.raw`export const renamed = (path: string) => /^(.*)\{(.*) => (.*)\}(.*)$/.exec(path);` + "\n");
  writeFileSync(path.join(root, "src", "disjoint.ts"), 'export const arrow = " => ";\n' + String.raw`export const renamed = (path: string) => /^([^{]*)\{([^}]*)\}$/.exec(path);` + "\n");
  writeFileSync(path.join(root, "vendor", "page.min.js"), String.raw`var r=function(p){return/^(.*)\{(.*) => (.*)\}(.*)$/.exec(p)};export{r};` + "\n");
  writeFileSync(path.join(root, "vendor", "worker-min.js"), String.raw`var r=function(p){return/^(.*)\{(.*) => (.*)\}(.*)$/.exec(p)};export{r};` + "\n");
  git("add", ".");
  git("commit", "-q", "-m", "renames");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/renames ${head} refs/heads/renames ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1, said.join("\n"));
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/churn\\.ts:2 \\(commit ${head.slice(0, 10)}\\) regexp/no-super-linear-backtracking: `));
  assert.ok(!refusal.includes("disjoint.ts"), refusal);
  assert.ok(!refusal.includes("vendor/"), refusal);
});

test("1.12 · a minified bundle (*.min.js) the push adds is still read for storytree's pattern rules: a tag-removing replace in it is refused by storytree/no-tag-strip, naming file, line, commit and rule, while the slow regex beside it gives no regexp/ line", (t) => {
  const { home, root, git } = machine(t);
  git("checkout", "-q", "-b", "bundle");
  mkdirSync(path.join(root, "vendor"));
  writeFileSync(path.join(root, "vendor", "page.min.js"), String.raw`var s=function(h){return h.replace(/<[^>]+>/g,"")},r=function(p){return/^(.*)\{(.*) => (.*)\}(.*)$/.exec(p)};export{s,r};` + "\n");
  git("add", ".");
  git("commit", "-q", "-m", "bundle");
  const head = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/bundle ${head} refs/heads/bundle ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 1, said.join("\n"));
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`vendor/page\\.min\\.js:1 \\(commit ${head.slice(0, 10)}\\) storytree/no-tag-strip: `));
  assert.doesNotMatch(refusal, /regexp\//);
});

const BODY = ["export const first = \"the first line of a file that moves\";", "export const second = \"the second line of a file that moves\";", "export const third = \"the third line of a file that moves\";", "export const fourth = \"the fourth line of a file that moves\";", "export const fifth = \"the fifth line of a file that moves\";"];
const UNRELATED = "export const sixth = \"an unrelated line the move adds\";";

test("1.14 · the push check reads a commit's git mv of a file already on origin against its rename source: a credential this machine holds that the file already had passes, through a pure move and a move with an unrelated edit, and a move that adds another credential is refused, naming the new path and that credential's kind only", (t) => {
  const { home, root, git, lane, github } = machine(t);
  mkdirSync(path.join(root, "config"));
  writeFileSync(path.join(root, "config", "app.txt"), [...BODY, `token=${lane}`, ""].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "a credential already on origin");
  git("push", "-q", "--no-verify", "origin", "main");
  git("checkout", "-q", "-b", "moves");
  mkdirSync(path.join(root, "settings"));
  git("mv", "config/app.txt", "settings/app.txt");
  git("commit", "-q", "-m", "move");
  const moved = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/moves ${moved} refs/heads/moves ${ZEROS}\n`, home, error: (line) => said.push(line) }), 0, said.join("\n"));

  git("push", "-q", "--no-verify", "origin", "moves");
  git("mv", "settings/app.txt", "settings/kept.txt");
  writeFileSync(path.join(root, "settings", "kept.txt"), [...BODY, `token=${lane}`, UNRELATED, ""].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "move and edit");
  const edited = git("rev-parse", "HEAD").trim();
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/moves ${edited} refs/heads/moves ${moved}\n`, home, error: (line) => said.push(line) }), 0, said.join("\n"));

  git("push", "-q", "--no-verify", "origin", "moves");
  git("mv", "settings/kept.txt", "settings/signed.txt");
  writeFileSync(path.join(root, "settings", "signed.txt"), [...BODY, `token=${lane}`, UNRELATED, `signed in with ${github}`, ""].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "move and add a credential");
  const leaky = git("rev-parse", "HEAD").trim();
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/moves ${leaky} refs/heads/moves ${edited}\n`, home, error: (line) => said.push(line) }), 1);
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`settings/signed\\.txt \\(commit ${leaky.slice(0, 10)}\\) adds the value of the GitHub command line's token \\(~/\\.config/gh/hosts\\.yml\\)`));
  assert.doesNotMatch(refusal, /storytree's lane login/, "the credential the file already had is not charged to the move");
  assert.ok(!refusal.includes("settings/kept.txt"), refusal);
});

test("1.14 · the push check reads a commit's git mv of a code file already on origin against its rename source: a storytree/no-tag-strip replace the file already had passes, through a pure move and a move with an unrelated edit, and a move that adds a second replace is refused by storytree/no-tag-strip, naming the new path, the added line and the commit", (t) => {
  const { home, root, git } = machine(t);
  const strip = "export const plain = (html: string): string => html.replace(/<[^>]+>/g, \"\");";
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "view.ts"), [...BODY, strip, ""].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "a replace already on origin");
  git("push", "-q", "--no-verify", "origin", "main");
  git("checkout", "-q", "-b", "moves");
  git("mv", "src/view.ts", "src/page.ts");
  git("commit", "-q", "-m", "move");
  const moved = git("rev-parse", "HEAD").trim();
  const said = [];
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/moves ${moved} refs/heads/moves ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) }), 0, said.join("\n"));

  git("push", "-q", "--no-verify", "origin", "moves");
  git("mv", "src/page.ts", "src/shown.ts");
  writeFileSync(path.join(root, "src", "shown.ts"), [...BODY, strip, UNRELATED, ""].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "move and edit");
  const edited = git("rev-parse", "HEAD").trim();
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/moves ${edited} refs/heads/moves ${moved}\n`, home, sources: [], error: (line) => said.push(line) }), 0, said.join("\n"));

  git("push", "-q", "--no-verify", "origin", "moves");
  git("mv", "src/shown.ts", "src/kept.ts");
  writeFileSync(path.join(root, "src", "kept.ts"), [...BODY, strip, UNRELATED, "export const bare = (html: string): string => html.replace(/<[^>]+>/g, \"\");", ""].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "move and add a replace");
  const added = git("rev-parse", "HEAD").trim();
  assert.equal(checkPush({ root, remote: "origin", stdin: `refs/heads/moves ${added} refs/heads/moves ${edited}\n`, home, sources: [], error: (line) => said.push(line) }), 1);
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/kept\\.ts:8 \\(commit ${added.slice(0, 10)}\\) storytree/no-tag-strip: `));
  assert.ok(!refusal.includes("src/shown.ts"), refusal);
});

test("1.15 · the push check judges each unpushed commit only by the CodeQL-shape rules: a house lint hit (storytree/numbered-test-asserts) one commit adds and a later commit fixes passes the push, while a CodeQL-shape pattern (storytree/no-tag-strip) so fixed is still refused, naming file, line, commit and rule", (t) => {
  const { home, root, git } = machine(t);
  const said = [];
  const checkBranch = (branch, head) => checkPush({ root, remote: "origin", stdin: `refs/heads/${branch} ${head} refs/heads/${branch} ${ZEROS}\n`, home, sources: [], error: (line) => said.push(line) });

  git("checkout", "-q", "-b", "house");
  mkdirSync(path.join(root, "src"));
  writeFileSync(path.join(root, "src", "area.test.mjs"), 'import { test } from "node:test";\ntest("1.1 · an area", () => {});\n');
  git("add", ".");
  git("commit", "-q", "-m", "a numbered test that asserts nothing");
  writeFileSync(path.join(root, "src", "area.test.mjs"), 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("1.1 · an area", () => {\n  assert.equal(1 + 1, 2);\n});\n');
  git("commit", "-q", "-am", "it asserts");
  assert.equal(checkBranch("house", git("rev-parse", "HEAD").trim()), 0, said.join("\n"));
  assert.deepEqual(said, []);

  git("checkout", "-q", "main");
  git("checkout", "-q", "-b", "strips");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(path.join(root, "src", "view.ts"), 'export const plain = (html: string): string => html.replace(/<[^>]+>/g, "");\n');
  git("add", ".");
  git("commit", "-q", "-m", "strip");
  const adding = git("rev-parse", "HEAD").trim();
  writeFileSync(path.join(root, "src", "view.ts"), "export const plain = (html: string): string => html.trim();\n");
  git("commit", "-q", "-am", "no strip");
  assert.equal(checkBranch("strips", git("rev-parse", "HEAD").trim()), 1);
  const refusal = said.join("\n");
  assert.match(refusal, new RegExp(`src/view\\.ts:1 \\(commit ${adding.slice(0, 10)}\\) storytree/no-tag-strip: `));
  assert.doesNotMatch(refusal, /numbered-test-asserts/);
});
