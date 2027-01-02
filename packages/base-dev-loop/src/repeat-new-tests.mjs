import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startedDirectly } from "./started-directly.mjs";

export const TIMES = 5;
const COMMAND_LIMIT = 16_000;
const MOVED = "packages/base-dev-loop/moved-tests.json";

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const NUMBERED = /^\d+\.\d+/;
const OPENER = /\/\/[^\r\n]*|\/\*|["'`]|\/(?<=(?:^|=>|[(,=:[!&|?{};+\-*%~^]|\breturn|\btypeof|\bcase)[ \t]*\/)/gm;
const LITERAL = {
  "/*": /\/\*(?:[\s\S]*?(\*\/)|[\s\S]*)/y,
  '"': /"(?:\\.|[^"\\])*("?)/y,
  "'": /'(?:\\.|[^'\\])*('?)/y,
  "`": /`(?:\\.|[^`\\])*(`?)/y,
  "/": /\/(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]|[^/\\\r\n[])*(?:(\/[a-z]*)|\[(?:\\.|[^\]\\\r\n])*)?/y,
};
const CALLED = /\b(?:test|it)(?:\.only)?\s*\(\s*$/;
const WRAPPER = /(?<![\w$.])(?:(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?|function\s+([\w$]+)\s*)\(/g;
const BODY = /^\s*(?::[^={]*)?(?:=>\s*)?\{/;
const COOKED = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

const escaped = (value) => value.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const hashOf = (body) => createHash("sha256").update(body).digest("hex").slice(0, 16);

function take(list, item) {
  const at = list.indexOf(item);
  return at >= 0 && list.splice(at, 1).length > 0;
}

function cooked(value) {
  return value.replace(/\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_, escape) =>
    escape.length > 1 ? String.fromCodePoint(parseInt(escape.replace(/^[ux]\{?|\}$/g, ""), 16)) : COOKED[escape] ?? escape);
}

function closeOf(code, from) {
  let depth = 1;
  for (let at = from; at < code.length; at += 1) {
    const char = code[at];
    if (char === "(" || char === "[" || char === "{") depth += 1;
    else if ((char === ")" || char === "]" || char === "}") && --depth === 0) return at;
  }
  return code.length;
}

function split(code, from, to) {
  const pieces = [];
  let start = from;
  for (let at = from; at < to; at += 1) {
    if (code[at] === "(" || code[at] === "[" || code[at] === "{") at = closeOf(code, at + 1);
    else if (code[at] === ",") {
      pieces.push([start, at]);
      start = at + 1;
    }
  }
  return [...pieces, [start, to]];
}

function bodyOf(text, code, from, to) {
  const [start, end] = split(code, from, to).findLast(([start, end]) => code.slice(start, end).trim() !== "") ?? [to, to];
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function wrapped(text, code, strings) {
  const wrappers = [];
  for (const match of code.matchAll(WRAPPER)) {
    const open = match.index + match[0].length - 1;
    const close = closeOf(code, open + 1);
    const body = BODY.exec(code.slice(close + 1));
    if (body === null) continue;
    const params = split(code, open + 1, close).map(([from, to]) => /^\s*(?:\.\.\.)?([\w$]+)/.exec(code.slice(from, to))?.[1]);
    wrappers.push({ name: match[1] ?? match[2], params, from: close + 1 + body[0].length, to: closeOf(code, close + 1 + body[0].length) });
  }
  const titled = new Map();
  for (const { at: start, value, template } of strings) {
    if (!template || !value.includes("${") || !CALLED.test(code.slice(Math.max(0, start - 40), start))) continue;
    const wrapper = wrappers.filter(({ from, to }) => from <= start && start < to).at(-1);
    if (wrapper !== undefined) titled.set(wrapper.name, { params: wrapper.params, parts: value.split(/\$\{([^{}]*)\}/) });
  }
  return [...titled].flatMap(([name, { params, parts }]) => [...code.matchAll(new RegExp(`(?<![\\w$.])${escaped(name)}\\s*\\(`, "g"))]
    .filter(({ index }) => !/\bfunction\s+$/.test(code.slice(Math.max(0, index - 20), index)))
    .map(({ index, 0: call }) => {
      const close = closeOf(code, index + call.length);
      const args = split(code, index + call.length, close);
      const values = args.map(([from, to]) => {
        const string = strings.find(({ at, end }) => from <= at && end <= to);
        return string === undefined || text.slice(from, to).trim() !== text.slice(string.at, string.end) || (string.template && string.value.includes("${")) ? undefined : cooked(string.value);
      });
      let test = "";
      let pattern = "";
      parts.forEach((part, slot) => {
        const value = slot % 2 === 0 ? cooked(part) : values[params.indexOf(part.trim())];
        test += value ?? `\${${part}}`;
        pattern += value === undefined ? ".*" : escaped(value);
      });
      return { line: text.slice(0, index).split("\n").length, test, pattern, body: bodyOf(text, code, args[0][1], close) };
    }));
}

function inert(text) {
  const strings = [];
  const unclosed = {};
  let code = "";
  let kept = 0;
  OPENER.lastIndex = 0;
  for (let found = OPENER.exec(text); found !== null; found = OPENER.exec(text)) {
    let [token] = found;
    const at = found.index;
    const literal = LITERAL[token];
    if (literal !== undefined) {
      if (at < unclosed[token]) continue;
      literal.lastIndex = at;
      const [whole, closed] = literal.exec(text);
      if (!closed) {
        unclosed[token] = at + whole.length;
        continue;
      }
      if (token !== "/*" && token !== "/") strings.push({ at, end: at + whole.length, value: whole.slice(1, -1), template: token === "`" });
      token = whole;
    }
    code += text.slice(kept, at) + token.replace(/[^\r\n]/g, " ");
    kept = OPENER.lastIndex = at + token.length;
  }
  return { code: code + text.slice(kept), strings };
}

function titlesIn(text) {
  const { code, strings } = inert(text);
  return [...strings
    .filter(({ at, value, template }) => CALLED.test(code.slice(Math.max(0, at - 40), at)) && !(template && value.includes("${")))
    .map(({ at, end, value }) => ({ line: text.slice(0, at).split("\n").length, test: cooked(value), pattern: escaped(cooked(value)), body: bodyOf(text, code, end, closeOf(code, end)) })),
  ...wrapped(text, code, strings)];
}

export function newTests(diff, { readFile, readBlob }) {
  const added = new Map();
  const removed = new Set();
  const gone = [];
  let file;
  let old;
  let tested = false;
  let line = 0;
  let oldLine = 0;
  for (const text of diff.split("\n")) {
    const header = /^diff --git a\/(\S+) b\/(\S+)$/.exec(text);
    if (header !== null) {
      file = TEST_FILE.test(header[2]) ? header[2] : undefined;
      tested = TEST_FILE.test(header[1]);
      old = undefined;
      continue;
    }
    const index = /^index ([0-9a-f]+)\.\.[0-9a-f]+/.exec(text);
    if (index !== null && tested && !/^0+$/.test(index[1])) {
      gone.push(old = { blob: index[1], lines: new Set() });
      continue;
    }
    if (file === undefined && old === undefined) continue;
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (hunk !== null) {
      oldLine = Number(hunk[1]);
      line = Number(hunk[2]);
      continue;
    }
    if (text.startsWith("+++") || text.startsWith("---")) continue;
    if (text.startsWith("+")) {
      if (file !== undefined) added.set(file, (added.get(file) ?? new Set()).add(line));
      line += 1;
    } else if (text.startsWith("-")) {
      if (file !== undefined) for (const title of titlesIn(text.slice(1))) removed.add(`${file}\0${title.test}`);
      old?.lines.add(oldLine);
      oldLine += 1;
    } else if (text.startsWith(" ")) {
      line += 1;
      oldLine += 1;
    }
  }
  const moved = new Map();
  for (const { blob, lines } of gone) {
    const text = readBlob(blob);
    if (text === undefined) continue;
    for (const { line, body } of titlesIn(text)) if (lines.has(line)) moved.set(body, (moved.get(body) ?? 0) + 1);
  }
  return [...added].flatMap(([file, lines]) => {
    const text = readFile(file);
    if (text === undefined) return [];
    return titlesIn(text).filter(({ line, test, body }) => {
      if (!NUMBERED.test(test) || !lines.has(line) || removed.has(`${file}\0${test}`)) return false;
      const left = moved.get(body) ?? 0;
      if (left === 0) return true;
      moved.set(body, left - 1);
      return false;
    }).map(({ line, test, pattern, body }) => ({ file, line, test, pattern, body }));
  });
}

export function namePattern(tests) {
  return `^(?:${[...new Set(tests.map(({ test, pattern }) => pattern ?? escaped(test)))].join("|")})$`;
}

const commandLength = (tests) => [...new Set(tests.map(({ file }) => file))].join(" ").length + namePattern(tests).length;

function packed(groups) {
  const batches = [];
  for (const group of groups) {
    const last = batches.at(-1);
    if (last !== undefined && commandLength([...last, ...group]) <= COMMAND_LIMIT) last.push(...group);
    else batches.push([...group]);
  }
  return batches;
}

function batched(tests) {
  const files = [...Map.groupBy(tests, ({ file }) => file).values()];
  const long = files.filter((own) => commandLength(own) > COMMAND_LIMIT);
  return [
    ...packed(files.filter((own) => !long.includes(own))),
    ...long.flatMap((own) => packed(Map.groupBy(own, (test) => namePattern([test])).values())),
  ];
}

function gitIn(cwd, env) {
  return (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
}

const quiet = (read) => { try { return read(); } catch { return undefined; } };

export function diffTests(root, diff) {
  const git = gitIn(root);
  const tests = newTests(diff, { readFile: (file) => quiet(() => readFileSync(path.join(root, file), "utf8")), readBlob: (blob) => quiet(() => git("cat-file", "blob", blob)) });
  const touched = diff.split("\n").includes(`diff --git a/${MOVED} b/${MOVED}`);
  const listed = (touched && quiet(() => JSON.parse(readFileSync(path.join(root, MOVED), "utf8")))) || [];
  return { tests, kept: tests.filter(({ body }) => !take(listed, hashOf(body))) };
}

function changeTests(root, base = "origin/main") {
  const git = gitIn(root);
  return diffTests(root, git("diff", "--no-color", "--no-ext-diff", git("merge-base", base, "HEAD").trim()));
}

export function changeNewTests(root, base) {
  return changeTests(root, base).kept;
}

const FIXED = {
  GIT_AUTHOR_NAME: "storytree", GIT_AUTHOR_EMAIL: "storytree@storytree.invalid", GIT_AUTHOR_DATE: "946684800 +0000",
  GIT_COMMITTER_NAME: "storytree", GIT_COMMITTER_EMAIL: "storytree@storytree.invalid", GIT_COMMITTER_DATE: "946684800 +0000",
};

const recordsIn = (list) => quiet(() => JSON.parse(list).filter((entry) => typeof entry === "object")) ?? [];

export function movedBase(root, from) {
  const top = path.resolve(root, gitIn(root)("rev-parse", "--show-cdup").trim());
  const git = gitIn(top);
  const listed = recordsIn(quiet(() => readFileSync(path.join(top, MOVED), "utf8")));
  if (listed.length === 0) return from;
  const landed = new Set(recordsIn(quiet(() => git("show", `${from}:${MOVED}`))).map((entry) => JSON.stringify(entry)));
  const record = listed.find((entry) => !landed.has(JSON.stringify(entry)));
  if (record === undefined) return from;
  const { commit, folder, to, tree } = record;
  if (quiet(() => git("rev-list", "--objects", "--verify-objects", tree)) === undefined) {
    throw new Error(`${to} was copied from ${folder} at commit ${commit}, and this checkout does not hold those files. Bring them back with: node packages/base-dev-loop/src/repeat-new-tests.mjs --moved-from <a checkout of ${folder} at ${commit}> --to ${to}`);
  }
  const scratch = mkdtempSync(path.join(tmpdir(), "moved-base-"));
  try {
    const indexed = gitIn(top, { ...process.env, ...FIXED, GIT_INDEX_FILE: path.join(scratch, "index") });
    indexed("read-tree", from);
    indexed("rm", "-r", "-q", "-f", "--cached", "--ignore-unmatch", "--", to);
    indexed("read-tree", `--prefix=${to}/`, tree);
    return indexed("-c", "i18n.commitEncoding=utf-8", "commit-tree", "--no-gpg-sign", "-p", from, "-m", `${folder} at ${commit}, copied to ${to}`, indexed("write-tree").trim()).trim();
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function copyIn(root, source, to) {
  const git = gitIn(source);
  const line = (...args) => git(...args).trim();
  const tree = line("rev-parse", "HEAD:./");
  const bytes = (cwd, args, input) => execFileSync("git", args, { cwd, input, maxBuffer: 1024 * 1024 * 1024, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  bytes(root, ["unpack-objects", "-q"], bytes(source, ["pack-objects", "--stdout", "-q"], git("rev-list", "--objects", tree)));
  const folder = path.posix.join(path.basename(line("rev-parse", "--show-toplevel")), line("rev-parse", "--show-prefix"), ".");
  return { commit: line("rev-parse", "HEAD"), folder, to, tree };
}

function writeMoved(root, folder, to) {
  const git = gitIn(path.resolve(folder));
  const theirs = git("ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0").filter((file) => TEST_FILE.test(file))
    .flatMap((file) => titlesIn(git("cat-file", "blob", `HEAD:./${file}`)).map(({ body }) => hashOf(body)));
  const { tests } = changeTests(root);
  const held = tests.map(({ body }) => hashOf(body)).filter((hash) => take(theirs, hash));
  const copied = to === undefined ? [] : [copyIn(root, path.resolve(folder), to)];
  writeFileSync(path.join(root, MOVED), `${JSON.stringify([...held, ...copied], null, 2)}\n`);
  console.log(`repeat: listed ${held.length} of ${tests.length} new tests as moved in ${MOVED}`);
}

function reds(root) {
  try {
    return readFileSync(path.join(root, ".pgtest", "red-runs.jsonl"), "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

export function repeatTests({ root, tests, times = TIMES, entry, env = process.env, print = console.log }) {
  if (tests.length === 0) {
    print("repeat: this change adds no numbered test, so nothing repeats");
    return 0;
  }
  print(`repeat: ${tests.length} new test${tests.length === 1 ? "" : "s"}, ${times} times each: ${tests.map(({ file, test }) => `${file} › ${test}`).join("; ")}`);
  const batches = batched(tests);
  const counts = new Map();
  for (let round = 1; round <= times; round += 1) {
    const started = Date.now();
    const failed = new Set();
    for (const batch of batches) {
      const files = [...new Set(batch.map(({ file }) => file))];
      const before = reds(root).length;
      const run = spawnSync(process.execPath, [...entry, ...files, `--test-name-pattern=${namePattern(batch)}`], { cwd: root, env, stdio: "inherit", windowsHide: true });
      if (run.error) {
        print(`repeat: the repeat could not start: ${run.error.message}`);
        return 1;
      }
      if (run.status === 0) continue;
      const seen = reds(root).slice(before);
      const named = batch.filter(({ file, test, pattern }) => seen.some((red) => red.file === file && new RegExp(`(?:^| › )(?:${pattern ?? escaped(test)})$`).test(red.test ?? "")));
      if (named.length > 0) for (const { file, test } of named) failed.add(`${file}\0${test}`);
      else for (const file of files) failed.add(`${file}\0`);
    }
    print(`repeat ${round} of ${times}: ${failed.size === 0 ? "passed" : "FAILED"} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    for (const key of failed) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (counts.size === 0) {
    print(`repeat: every new test passed all ${times} times`);
    return 0;
  }
  for (const [key, failed] of counts) {
    const [file, test] = key.split("\0");
    print(`flaky: ${file}${test === "" ? "" : ` › ${test}`} failed ${failed} of ${times} repeats. A new test that does not pass every time is weak: investigate it (ADR-1352), never file it as friction.`);
  }
  return 1;
}

if (startedDirectly(import.meta.url)) {
  const args = process.argv.slice(2);
  const root = process.cwd();
  const movedFrom = args.indexOf("--moved-from");
  const movedTo = args.indexOf("--to");
  if (movedFrom >= 0) writeMoved(root, args[movedFrom + 1], movedTo < 0 ? undefined : path.posix.normalize(args[movedTo + 1].replaceAll("\\", "/")).replace(/\/$/, ""));
  else {
    const times = Number(args.find((arg) => arg.startsWith("--times="))?.slice("--times=".length) ?? TIMES);
    const entry = args.find((arg) => !arg.startsWith("--")) ?? path.relative(root, fileURLToPath(new URL("./test.mjs", import.meta.url)));
    const { tests, kept } = changeTests(root);
    if (kept.length < tests.length) console.log(`repeat: ${tests.length - kept.length} counted as moved, listed in ${MOVED}`);
    process.exitCode = repeatTests({ root, tests: kept, times, entry: ["--import", "tsx", entry] });
  }
}
