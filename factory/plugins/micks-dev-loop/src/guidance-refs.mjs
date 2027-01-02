import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { commandAt, commandWords } from "@storytree/session-management/leading-words";

const PNPM_BUILT_INS = new Set([
  "add", "approve-builds", "audit", "bin", "cache", "config", "create", "dedupe", "deploy", "dlx", "doctor", "env", "exec", "fetch", "help", "i",
  "import", "init", "install", "install-test", "it", "licenses", "link", "list", "ln", "ls", "outdated", "pack", "patch", "patch-commit", "patch-remove",
  "prune", "publish", "rebuild", "remove", "rm", "root", "run", "run-script", "self-update", "server", "setup", "start", "store", "t", "test", "uninstall",
  "unlink", "up", "update", "upgrade", "why",
]);
const PNPM_FLAGS_WITH_VALUE = new Set(["--filter", "-F", "-C", "--dir", "--reporter", "--loglevel"]);
const GENERATED = /GENERATED from the library's "([^"]+)" (agent role|process)/;
const ORCHESTRATOR = `the library's "session-orchestrator" agent role`;

function guidanceFiles(root) {
  const files = [];
  const add = (file, recordAt) => {
    const full = path.join(root, file);
    if (existsSync(full)) files.push({ file, lines: readFileSync(full, "utf8").split(/\r?\n/), recordAt });
  };
  add("CLAUDE.md", (lines, index) => {
    const start = lines.findIndex((line) => line.startsWith("<!-- storytree:guidance START"));
    const end = lines.findIndex((line) => line.startsWith("<!-- storytree:guidance END"));
    return start !== -1 && index > start && (end === -1 || index < end) ? ORCHESTRATOR : "hand-written in CLAUDE.md";
  });
  add("AGENTS.md", () => ORCHESTRATOR);
  const generated = (lines) => {
    const found = lines.join("\n").match(GENERATED);
    return found ? `the library's "${found[1]}" ${found[2]}` : "hand-written, with no generated marker";
  };
  const agents = path.join(root, ".claude/agents");
  if (existsSync(agents)) for (const name of readdirSync(agents).filter((entry) => entry.endsWith(".md")).sort()) add(`.claude/agents/${name}`, generated);
  const skills = path.join(root, ".claude/skills");
  if (existsSync(skills)) for (const name of readdirSync(skills).sort()) add(`.claude/skills/${name}/SKILL.md`, generated);
  return files.map((entry) => ({ ...entry, recordAt: (index) => entry.recordAt(entry.lines, index) }));
}

function codeIn(lines) {
  const code = [];
  let fenced = false;
  lines.forEach((text, index) => {
    if (/^\s*(```|~~~)/.test(text)) {
      fenced = !fenced;
      return;
    }
    if (fenced) code.push({ line: index + 1, text });
    else for (const span of text.matchAll(/`([^`]+)`/g)) code.push({ line: index + 1, text: span[1] });
  });
  return code;
}

const words = (text) => text.trim().split(/\s+/).filter(Boolean);

function namedIn(segment) {
  const text = segment.replace(/^\s*\$\s+/, "");
  const split = commandWords(text);
  const tokens = split.slice(commandAt(split).at);
  const refs = [];
  let storytree = -1;
  if (tokens[0] === "pnpm") {
    let at = 1;
    let elsewhere = false;
    for (; at < tokens.length; at++) {
      if (PNPM_FLAGS_WITH_VALUE.has(tokens[at])) {
        elsewhere = true;
        at++;
      } else if (tokens[at] === "-r" || tokens[at] === "--recursive") elsewhere = true;
      else if (!tokens[at].startsWith("-") && tokens[at] !== "run" && tokens[at] !== "run-script") break;
    }
    const word = tokens[at];
    if (word === "storytree") storytree = at;
    else if (!elsewhere && word !== undefined && /^[A-Za-z0-9][\w:.-]*$/.test(word)) refs.push({ kind: "pnpm", word });
    if (storytree === -1) return refs;
  } else if (tokens[0] === "storytree") storytree = 0;
  if (storytree !== -1) {
    const rest = tokens.slice(storytree + 1);
    const run = [];
    for (const token of rest) {
      if (!/^[A-Za-z][\w-]*$/.test(token)) break;
      run.push(token);
    }
    const flags = rest.filter((token) => /^--[A-Za-z][\w-]*(=.*)?$/.test(token)).map((token) => token.split("=")[0]);
    return [{ kind: "storytree", words: run, flags }];
  }
  for (const raw of words(text)) {
    const token = raw.replace(/^[("'`]+/, "").replace(/(?<![)"'`,.;:])[)"'`,.;:]+$/, "").replace(/:\d+(:\d+)?$/, "").replace(/^\.\//, "");
    if (!token.includes("/") || /[*?[\]{}<>~$=]|:\/\//.test(token) || token.startsWith("/") || token.startsWith("-")) continue;
    refs.push({ kind: "path", token });
  }
  return refs;
}

function namedRefs(lines) {
  return codeIn(lines).flatMap(({ line, text }) => text.split(/(?:(?<!\s)\s+)?(?:&&|\|\||;|\|)\s*/).flatMap((segment) => namedIn(segment).map((ref) => ({ line, ...ref }))));
}

function literalsOf(usageLine) {
  const literal = [];
  for (const token of words(usageLine).slice(1)) {
    if (!/^[A-Za-z][\w|-]*$/.test(token)) break;
    literal.push(token);
  }
  return literal;
}

const reaches = (literal, mention) => literal.length <= mention.length && literal.every((word, index) => word.split("|").includes(mention[index]));
const listsFlag = (usageLine, flag) => usageLine.includes("--<") || new RegExp(`(^|[^\\w-])${flag}(?![\\w-])`).test(usageLine);

export function staleRefs(root, usage) {
  const scripts = existsSync(path.join(root, "package.json")) ? (JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts ?? {}) : {};
  const found = [];
  for (const { file, lines, recordAt } of guidanceFiles(root)) {
    for (const ref of namedRefs(lines)) {
      const report = (name, why) => found.push({ file, line: ref.line, name, why, record: recordAt(ref.line - 1) });
      if (ref.kind === "path") {
        if (existsSync(path.join(root, ref.token.split("/")[0])) && !existsSync(path.join(root, ref.token))) report(ref.token, "no such path in this checkout");
      } else if (ref.kind === "pnpm") {
        if (!(ref.word in scripts) && !PNPM_BUILT_INS.has(ref.word)) report(`pnpm ${ref.word}`, "neither a package.json script nor a pnpm command");
      } else if (usage !== undefined && ref.words.length > 0) {
        const [family] = ref.words;
        if (!usage.families.includes(family)) {
          report(`storytree ${family}`, "the storytree command line has no such family");
          continue;
        }
        const usageLines = usage.lines[family];
        if (usageLines === undefined) continue;
        const reached = usageLines.map((text) => ({ text, literal: literalsOf(text) })).filter(({ literal }) => reaches(literal, ref.words));
        if (reached.length === 0) {
          if (!usageLines.some((text) => reaches(ref.words, literalsOf(text)))) report(`storytree ${ref.words.join(" ")}`, `no usage line of storytree ${family} reaches this command`);
          continue;
        }
        const longest = Math.max(...reached.map(({ literal }) => literal.length));
        const best = reached.filter(({ literal }) => literal.length === longest);
        for (const flag of ref.flags) if (!best.some(({ text }) => listsFlag(text, flag))) report(flag, `no usage line reaching storytree ${ref.words.join(" ")} lists this flag`);
      }
    }
  }
  return found;
}

function namedFamilies(root) {
  const named = new Set();
  for (const { lines } of guidanceFiles(root)) for (const ref of namedRefs(lines)) if (ref.kind === "storytree" && ref.words.length > 0) named.add(ref.words[0]);
  return [...named];
}

function runStorytree(root, args) {
  const [command, argv, shell] = process.env.npm_execpath
    ? [process.execPath, [process.env.npm_execpath, "run", "-s", "storytree", ...args], false]
    : ["pnpm", ["run", "-s", "storytree", ...args], process.platform === "win32"];
  return new Promise((resolve) => {
    const child = spawn(command, argv, { cwd: root, shell, stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.once("error", () => resolve({ code: -1, stdout: "" }));
    child.once("close", (code) => resolve({ code, stdout }));
  });
}

export async function cliUsage(root, families) {
  try {
    const manifest = path.join(root, "package.json");
    if (!existsSync(manifest) || JSON.parse(readFileSync(manifest, "utf8")).scripts?.storytree === undefined) return undefined;
    const top = await runStorytree(root, ["--help"]);
    if (top.code !== 0) return undefined;
    const listed = top.stdout.split(/\r?\n/);
    const start = listed.findIndex((line) => line.trim() === "Families:");
    if (start === -1) return undefined;
    const known = [];
    for (const line of listed.slice(start + 1)) {
      const family = line.match(/^ {2}(\S+)/)?.[1];
      if (family === undefined) break;
      known.push(family);
    }
    if (known.length === 0) return undefined;
    const asked = families.filter((family) => known.includes(family));
    const helps = await Promise.all(asked.map((family) => runStorytree(root, [family, "--help"])));
    if (helps.some(({ code }) => code !== 0)) return undefined;
    const lines = {};
    asked.forEach((family, index) => {
      lines[family] = helps[index].stdout.split(/\r?\n/).filter((line) => line.startsWith("  storytree ")).map((line) => line.trim());
    });
    return { families: known, lines };
  } catch {
    return undefined;
  }
}

async function check(root) {
  const usage = await cliUsage(root, namedFamilies(root));
  const stale = staleRefs(root, usage);
  const out = stale.map(({ file, line, name, why, record }) => {
    const origin = record.startsWith("hand-written") ? `${record}; fix ${file} by hand` : `generated from ${record}; fix it there and run pnpm build:guidance`;
    return `Note, not failing: ${file}:${line} names ${name}: ${why} (${origin})`;
  });
  if (usage === undefined) out.push("Note, not failing: storytree commands were not checked: the checkout's storytree script gave no family list and usage");
  if (stale.length === 0) out.unshift("every path, script and command named in the guidance exists");
  return { stale, out };
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const asking = process.argv.includes("--when");
  try {
    const { stale, out } = await check(process.cwd());
    if (asking) console.log(JSON.stringify(stale.length > 0 ? { run: true, reason: `${stale.length} ${stale.length === 1 ? "note" : "notes"}, not failing` } : { run: true }));
    else console.log(out.join("\n"));
  } catch (error) {
    if (asking) console.log(JSON.stringify({ run: true }));
    else console.log(`Note, not failing: the guidance's names were not checked: ${error.message}`);
  }
  process.exitCode = 0;
}
