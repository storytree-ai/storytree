import { readFileSync, statSync } from "node:fs";
import path from "node:path";

export const WORKSPACE_ROOTS = ["packages", "apps", "factory/plugins"];
export const inWorkspace = (file) => WORKSPACE_ROOTS.some((base) => file.startsWith(`${base}/`));
export const DOCS = "docs/";
export const WORKFLOWS = ".github/workflows/";
const WORKFLOW_TOKEN = /(?<![\w./-])\.github\/workflows[\w./*-]*/g;
export const GUIDANCE = ["CLAUDE.md", "AGENTS.md", ".claude/agents/", ".claude/skills/", ".codex/agents/", ".agents/skills/"];
export const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
export const RELATIVE_PATH = /["'`](\.{1,2}\/[^"'`$\r\n]*)["'`]/g;
export const ROOTED = /\b(?:join|resolve)\(\s*[\w.]+(?:\(\))?\s*,\s*((?:["'`][^"'`$\r\n]*["'`]\s*,\s*)*["'`][^"'`$\r\n]*["'`])/g;
export const LITERAL = /["'`]([^"'`$\r\n]*)["'`]/g;
const UNREADABLE_CALL = /\b(?:import|require)\s*\(\s*(?!["'][^"'`]*["']\s*[,)])[^)\s]/;
const UNREADABLE_URL = /\bnew\s+URL\s*\(\s*`\.{1,2}\/[^`]*\$\{/;
export const OUTSIDE_WORKSPACE_IMPORTS = {
  "packages/browser-pictures/src/browser/launch.ts": ["import(launchPlan(machine).module)"],
  "apps/desktop/src/renderer/plugin-views.ts": ["import(url)"],
};
export const SPECIFIER = /["'`](@?[\w.-]+(?:\/[\w.-]+)*)["'`]/g;
export const HASH_SPECIFIER = /["'`](#[\w.-]+(?:\/[\w.-]+)*)["'`]/g;
export const TYPE_ONLY = /\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?|\w+)\s+from\s*(["'])[^"'\r\n]*\1/g;
export const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;

export function readManifest(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return undefined;
  }
}

export function rootReads(root, runs) {
  const reads = new Set();
  for (const [, run] of runs.matchAll(ROOTED)) {
    const joined = path.posix.normalize([...run.matchAll(LITERAL)].map(([, segment]) => segment).join("/"));
    if (!inWorkspace(joined)) continue;
    try {
      if (statSync(path.join(root, joined)).isFile()) reads.add(joined);
    } catch {}
  }
  return [...reads];
}

export function workflowReads(runs) {
  const reads = new Set();
  const named = (token) => {
    const star = token.indexOf("*");
    const cut = star < 0 ? token : token.slice(0, token.lastIndexOf("/", star) + 1);
    reads.add(cut === ".github/workflows" ? WORKFLOWS : cut);
  };
  for (const [token] of runs.matchAll(WORKFLOW_TOKEN)) named(token);
  for (const [, run] of runs.matchAll(ROOTED)) {
    const joined = path.posix.normalize([...run.matchAll(LITERAL)].map(([, segment]) => segment).join("/"));
    if (joined === ".github") reads.add(WORKFLOWS);
    else if (joined === ".github/workflows" || joined.startsWith(WORKFLOWS)) named(joined);
  }
  return [...reads];
}

export const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+\-*%<>~^]|\b(?:return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await))$/;

export function withoutComments(text, { blankLiterals = false, blankStrings = false } = {}) {
  let out = "";
  let i = 0;
  const braces = [];
  const copyFrom = (start) => (out += text.slice(start, i));
  const copyString = (start) => {
    const quote = text[start];
    const closed = text[i - 1] === quote;
    out += blankLiterals || blankStrings ? quote + (closed ? quote : "") : text.slice(start, i);
  };
  const copyTemplate = (start) => {
    const piece = text.slice(start, i);
    out += blankLiterals ? (piece.endsWith("${") ? "${" : piece.endsWith("`") ? "`" : "") : piece;
  };
  const templateRest = () => {
    const start = i;
    while (i < text.length && text[i] !== "`") {
      if (text[i] === "\\") i += 2;
      else if (text[i] === "$" && text[i + 1] === "{") {
        i += 2;
        braces.push(0);
        return copyTemplate(start);
      } else i++;
    }
    i++;
    copyTemplate(start);
  };
  while (i < text.length) {
    const c = text[i];
    const start = i;
    if (c === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (c === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end === -1 ? text.length : end + 2;
      out += ` ${text.slice(start, i).replace(/[^\n]/g, "")}`;
    } else if (c === '"' || c === "'") {
      for (i++; i < text.length && text[i] !== c && text[i] !== "\n"; i++) if (text[i] === "\\") i++;
      i++;
      copyString(start);
    } else if (c === "`") {
      out += c;
      i++;
      templateRest();
    } else if (c === "/" && BEFORE_REGEX.test(out.trimEnd().slice(-7))) {
      for (let inClass = false, at = i + 1; i < text.length && text[i] !== "\n"; i++) {
        if (text[i] === "\\") i++;
        else if (text[i] === "[") inClass = true;
        else if (text[i] === "]") inClass = false;
        else if (text[i] === "/" && !inClass && i >= at) break;
      }
      i++;
      copyFrom(start);
    } else if (c === "}" && braces.at(-1) === 0) {
      braces.pop();
      out += c;
      i++;
      templateRest();
    } else {
      if (braces.length > 0 && (c === "{" || c === "}")) braces[braces.length - 1] += c === "{" ? 1 : -1;
      out += c;
      i++;
    }
  }
  return out;
}

export function unreadableImport(text, file) {
  const stripped = (OUTSIDE_WORKSPACE_IMPORTS[file] ?? []).reduce((rest, call) => rest.replaceAll(call, ""), text);
  return UNREADABLE_CALL.test(withoutComments(stripped, { blankLiterals: true })) || UNREADABLE_URL.test(withoutComments(stripped, { blankStrings: true }));
}

export function full(reason) {
  return { mode: "full", reason };
}

export function normalized(files) {
  return files.map((f) => f.replace(/\\/g, "/").replace(/^\.\//, "")).filter(Boolean);
}

export function reads(pkg, file) {
  const { files = [], folders = [] } = pkg.through ?? {};
  return files.includes(file) || folders.some((folder) => file.startsWith(folder));
}

export function isGuidance(file) {
  return GUIDANCE.some((entry) => (entry.endsWith("/") ? file.startsWith(entry) : file === entry));
}

export function isWorkflow(file) {
  return file.startsWith(WORKFLOWS);
}

export function measuredRoot(file) {
  return file.startsWith(DOCS) || isGuidance(file) || isWorkflow(file);
}

export function readersOf(pkg, file) {
  return (pkg.readers ?? []).filter(({ target, at }) => (file === target || file.startsWith(`${target.replace(/\/$/, "")}/`))).map(({ at }) => at);
}
