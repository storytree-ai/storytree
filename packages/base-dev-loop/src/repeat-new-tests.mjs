import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startedDirectly } from "./started-directly.mjs";

export const TIMES = 5;
const MOVED = "packages/base-dev-loop/moved-tests.json";

const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const NUMBERED = /^\d+\.\d+/;
const NUMBER = /^(?:[\w-]+ )?\d+\.\d+(?: · )?/;
const OPENER = /\/\/[^\r\n]*|\/\*|["'`]|\/(?<=(?:^|=>|[(,=:[!&|?{};+\-*%~^]|\breturn|\btypeof|\bcase)[ \t]*\/)/gm;
const LITERAL = {
  "/*": /\/\*(?:[\s\S]*?(\*\/)|[\s\S]*)/y,
  '"': /"(?:\\.|[^"\\])*("?)/y,
  "'": /'(?:\\.|[^'\\])*('?)/y,
  "`": /`(?:\\.|[^`\\])*(`?)/y,
  "/": /\/(?:\\.|\[(?:\\.|[^\]\\\r\n])*\]?|[^/\\\r\n[])*(\/[a-z]*)?/y,
};
const CALLED = /\b(?:test|it)(?:\.only)?\s*\(\s*$/;
const ASSIGNED = /\s*(?::(?:=>|[^;=])*)?=\s*/.source;
const WRAPPER = new RegExp(`(?<![\\w$.])(?:(?:const|let|var)\\s+([\\w$]+)${ASSIGNED}(?:async\\s*)?|function\\s+([\\w$]+)\\s*|(?:return\\s|=>)\\s*(?:async\\s*)?(?:function\\s*)?)\\(`, "g");
const IMPORT = /\bimport\s*\{([^}]*)\}\s*from\b/g;
const BODY = /^\s*(?::[^={]*)?(?:=>(?:\s*\{)?|\{)/;
const COOKED = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", 0: "\0" };

const escaped = (value) => value.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const callsNamed = (name) => new RegExp(`(?<![\\w$.])${escaped(name)}\\s*\\(`, "g");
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

function endOf(code, from) {
  for (let at = from; at < code.length; at += 1) {
    if ("([{".includes(code[at])) at = closeOf(code, at + 1);
    else if (")]};,".includes(code[at])) return at;
  }
  return code.length;
}

function wrappersIn(code) {
  const wrappers = [];
  for (const match of code.matchAll(WRAPPER)) {
    const open = match.index + match[0].length - 1;
    const close = closeOf(code, open + 1);
    const body = BODY.exec(code.slice(close + 1));
    if (body === null) continue;
    const params = split(code, open + 1, close).map(([from, to]) => /^\s*(?:\.\.\.)?([\w$]+)/.exec(code.slice(from, to))?.[1]);
    const from = close + 1 + body[0].length;
    wrappers.push({ name: match[1] ?? match[2], params, from, to: body[0].endsWith("{") ? closeOf(code, from) : endOf(code, from) });
  }
  return wrappers;
}

function helpersIn(text, helpers) {
  const { code, strings } = inert(text);
  const wrappers = wrappersIn(code);
  const lineAt = (at) => text.slice(0, at).split("\n").length;
  const enclosing = (at) => {
    const around = wrappers.filter(({ from, to }) => from <= at && at < to);
    return { wrapper: around.at(-1), name: around.findLast(({ name }) => name !== undefined)?.name };
  };
  const define = ({ wrapper, name }, parts, own, runs) => helpers.set(name, { made: wrapper.name === undefined, params: wrapper.params, parts, own, runs });
  for (const { at, end, value, template } of strings) {
    if (!template || !value.includes("${") || !CALLED.test(code.slice(Math.max(0, at - 40), at))) continue;
    const around = enclosing(at);
    if (around.name !== undefined) define(around, value.split(/\$\{([^{}]*)\}/).map((part, slot) => (slot % 2 === 0 ? cooked(part) : part)), lineAt(at), bodyOf(text, code, end, closeOf(code, end)));
  }
  const callsOf = ([name, { params, parts, own, runs }]) => [...code.matchAll(callsNamed(name))]
    .filter(({ index }) => !/\bfunction\s+$/.test(code.slice(Math.max(0, index - 20), index)))
    .map(({ index, 0: call }) => {
      const close = closeOf(code, index + call.length);
      const args = split(code, index + call.length, close);
      const values = args.map(([from, to]) => {
        const string = strings.find(({ at, end }) => from <= at && end <= to);
        return string === undefined || text.slice(from, to).trim() !== text.slice(string.at, string.end) || (string.template && string.value.includes("${")) ? undefined : cooked(string.value);
      });
      const around = enclosing(index);
      const filled = [parts[0]];
      const titled = new Set();
      let last = 0;
      let passing = false;
      for (let slot = 1; slot < parts.length; slot += 2) {
        const param = params.indexOf(parts[slot].trim());
        last = Math.max(last, param);
        if (values[param] !== undefined) {
          titled.add(param);
          filled[filled.length - 1] += values[param] + parts[slot + 1];
        } else {
          const arg = code.slice(...(args[param] ?? [0, 0])).trim();
          const passed = around.wrapper?.params.includes(arg) === true;
          passing ||= passed;
          filled.push(passed ? arg : parts[slot], parts[slot + 1]);
        }
      }
      const test = filled.map((part, slot) => (slot % 2 === 0 ? part : `\${${part}}`)).join("");
      const bare = !/=>|\bfunction\b/.test(code.slice(index + call.length, close));
      const others = () => args.filter((_, at) => !titled.has(at)).map(([from, to]) => text.slice(from, to).replace(/\s+/g, " ").trim()).filter(Boolean);
      return {
        line: lineAt(index), test, parts: filled.filter((_, slot) => slot % 2 === 0), bare,
        body: bare ? JSON.stringify([test.replace(NUMBER, ""), others(), runs]) : bodyOf(text, code, args[0][1], close),
        from: args[last]?.[1] ?? close, to: close, own, passes: passing ? { ...around, filled, runs } : undefined,
      };
    });
  let size;
  let calls;
  do {
    size = helpers.size;
    for (const [name, { made, ...helper }] of helpers) {
      if (!made) continue;
      for (const [, into] of code.matchAll(new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+([\\w$]+)${ASSIGNED}${escaped(name)}\\s*\\(`, "g"))) if (!helpers.has(into)) helpers.set(into, helper);
    }
    calls = [...helpers].filter(([, { made }]) => !made).flatMap(callsOf);
    for (const { passes, own } of calls) if (passes?.name !== undefined && !helpers.has(passes.name)) define(passes, passes.filled, own, passes.runs);
  } while (helpers.size > size);
  return { helpers, calls: calls.filter(({ passes }) => passes === undefined).sort((a, b) => a.line - b.line) };
}

function importedBy(text, readImport, folder, seen) {
  const { code, strings } = inert(text);
  const imported = new Map();
  for (const match of code.matchAll(IMPORT)) {
    const specifier = strings.find(({ at }) => at >= match.index + match[0].length)?.value;
    if (!specifier?.startsWith(".")) continue;
    const called = [...match[1].matchAll(/([\w$]+)(?:\s+as\s+([\w$]+))?/g)].filter(([, name, as = name]) => callsNamed(as).test(code));
    if (called.length === 0) continue;
    const at = path.posix.join(folder, specifier);
    if (!seen.has(at)) {
      seen.set(at, new Map());
      const source = readImport(at) ?? readImport(at.replace(/\.([cm]?)js$/, ".$1ts"));
      if (source !== undefined) seen.set(at, helpersIn(source, importedBy(source, readImport, path.posix.dirname(at), seen)).helpers);
    }
    const helpers = seen.get(at);
    for (const [, name, as = name] of called) if (helpers.has(name)) imported.set(as, { ...helpers.get(name), own: undefined });
  }
  return imported;
}

export function helperTests(text, readImport) {
  return helpersIn(text, importedBy(text, readImport, ".", new Map())).calls;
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

function beside(file, read) {
  return (specifier) => read(path.posix.join(path.posix.dirname(file), specifier));
}

function titlesIn(text, readImport = () => undefined) {
  const { code, strings } = inert(text);
  return [...strings
    .filter(({ at, value, template }) => CALLED.test(code.slice(Math.max(0, at - 40), at)) && !(template && value.includes("${")))
    .map(({ at, end, value }) => ({ line: text.slice(0, at).split("\n").length, test: cooked(value), pattern: escaped(cooked(value)), body: bodyOf(text, code, end, closeOf(code, end)) })),
  ...helperTests(text, readImport).map(({ line, test, parts, body }) => ({ line, test, pattern: parts.map(escaped).join(".*"), body }))];
}

export function newTests(diff, { readFile, readBlob, readBefore }) {
  const added = new Map();
  const removed = new Set();
  const gone = [];
  let file;
  let paths;
  let old;
  let tested = false;
  let line = 0;
  let oldLine = 0;
  for (const text of diff.split("\n")) {
    const header = /^diff --git a\/(\S+) b\/(\S+)$/.exec(text);
    if (header !== null) {
      file = TEST_FILE.test(header[2]) ? header[2] : undefined;
      tested = TEST_FILE.test(header[1]);
      paths = header;
      old = undefined;
      continue;
    }
    const index = /^index ([0-9a-f]+)\.\.[0-9a-f]+/.exec(text);
    if (index !== null && tested && !/^0+$/.test(index[1])) {
      gone.push(old = { blob: index[1], lines: new Set(), was: paths[1], now: paths[2] });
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
  for (const { blob, lines, was, now } of gone) {
    const text = readBlob(blob);
    if (text === undefined) continue;
    const readImport = beside(was, readBefore(blob, was));
    for (const { line, test } of helperTests(text, readImport)) if (lines.has(line)) removed.add(`${now}\0${test}`);
    for (const { line, body } of titlesIn(text, readImport)) if (lines.has(line)) moved.set(body, (moved.get(body) ?? 0) + 1);
  }
  return [...added].flatMap(([file, lines]) => {
    const text = readFile(file);
    if (text === undefined) return [];
    return titlesIn(text, beside(file, readFile)).filter(({ line, test, body }) => {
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

function gitIn(cwd) {
  return (...args) => execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
}

function quiet(read) {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export function heldBefore(root, blob, file) {
  const git = gitIn(root);
  const holds = (commit) => quiet(() => git("rev-parse", `${commit}:${file}`))?.startsWith(blob);
  const texts = new Map();
  let state;
  const stateOf = () => {
    const found = quiet(() => git("log", "-1", "-m", "--format=%H %P", `--find-object=${blob}`, "--", file)) ?? "";
    const [commit, ...parents] = found.split("\n")[0].split(" ");
    if (commit === "") return "";
    return holds(commit) ? "HEAD" : parents.find(holds) ?? "";
  };
  return (imported) => {
    if (!texts.has(imported)) {
      state ??= stateOf();
      texts.set(imported, quiet(() => (state === "" ? readFileSync(path.join(root, imported), "utf8") : git("cat-file", "blob", `${state}:${imported}`))));
    }
    return texts.get(imported);
  };
}

export function diffTests(root, diff) {
  const git = gitIn(root);
  const tests = newTests(diff, { readFile: (file) => quiet(() => readFileSync(path.join(root, file), "utf8")), readBlob: (blob) => quiet(() => git("cat-file", "blob", blob)), readBefore: (blob, file) => heldBefore(root, blob, file) });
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

function writeMoved(root, folder) {
  const git = gitIn(path.resolve(folder));
  const theirs = git("ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0").filter((file) => TEST_FILE.test(file))
    .flatMap((file) => titlesIn(git("cat-file", "blob", `HEAD:./${file}`), beside(file, (imported) => quiet(() => git("cat-file", "blob", `HEAD:./${imported}`)))).map(({ body }) => hashOf(body)));
  const { tests } = changeTests(root);
  const held = tests.map(({ body }) => hashOf(body)).filter((hash) => take(theirs, hash));
  writeFileSync(path.join(root, MOVED), `${JSON.stringify(held, null, 2)}\n`);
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
  const files = [...new Set(tests.map(({ file }) => file))];
  print(`repeat: ${tests.length} new test${tests.length === 1 ? "" : "s"}, ${times} times each: ${tests.map(({ file, test }) => `${file} › ${test}`).join("; ")}`);
  const counts = new Map();
  const count = (key) => counts.set(key, (counts.get(key) ?? 0) + 1);
  for (let round = 1; round <= times; round += 1) {
    const before = reds(root).length;
    const started = Date.now();
    const run = spawnSync(process.execPath, [...entry, ...files, `--test-name-pattern=${namePattern(tests)}`], { cwd: root, env, stdio: "inherit", windowsHide: true });
    print(`repeat ${round} of ${times}: ${run.status === 0 ? "passed" : "FAILED"} in ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (run.status === 0) continue;
    const seen = reds(root).slice(before);
    const named = tests.filter(({ file, test, pattern }) => seen.some((red) => red.file === file && new RegExp(`(?:^| › )(?:${pattern ?? escaped(test)})$`).test(red.test ?? "")));
    if (named.length > 0) for (const { file, test } of named) count(`${file}\0${test}`);
    else for (const file of files) count(`${file}\0`);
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
  if (movedFrom >= 0) writeMoved(root, args[movedFrom + 1]);
  else {
    const times = Number(args.find((arg) => arg.startsWith("--times="))?.slice("--times=".length) ?? TIMES);
    const entry = args.find((arg) => !arg.startsWith("--")) ?? path.relative(root, fileURLToPath(new URL("./test.mjs", import.meta.url)));
    const { tests, kept } = changeTests(root);
    if (kept.length < tests.length) console.log(`repeat: ${tests.length - kept.length} counted as moved, listed in ${MOVED}`);
    process.exitCode = repeatTests({ root, tests: kept, times, entry: ["--import", "tsx", entry] });
  }
}
