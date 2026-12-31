import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { parseSync } from "oxc-parser";

const LIBRARY = "packages/library";
const OWNERS = [LIBRARY, "packages/work-records"];
const GROUPS = ["packages", "apps", "factory/plugins"];
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TAKES_LIBRARY = /^@storytree\/library(?:\/|$)/;
const NOT_SOURCE = /^(?:node_modules|dist|\..*)$/;

export function workImportProblems(root) {
  const work = workNames(root);
  if (work.size === 0) return [];
  const problems = new Set();
  for (const file of GROUPS.flatMap((group) => sourceFiles(root, group))) {
    if (OWNERS.some((owner) => file.startsWith(`${owner}/`))) continue;
    const text = readFileSync(path.join(root, file), "utf8");
    if (!text.includes("@storytree/library") || ![...work].some((name) => text.includes(name))) continue;
    for (const name of namesTaken(file, text)) {
      if (work.has(name)) problems.add(`${file} takes ${name} from The library's work records: take it through Work records (@storytree/work-records) instead`);
    }
  }
  return [...problems].sort();
}

function sourceFiles(root, folder) {
  let entries;
  try {
    entries = readdirSync(path.join(root, folder), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (NOT_SOURCE.test(entry.name)) return [];
    const at = `${folder}/${entry.name}`;
    if (entry.isDirectory()) return sourceFiles(root, at);
    return SOURCE_FILE.test(entry.name) ? [at] : [];
  });
}

const literal = (node) => (node?.type === "Literal" && typeof node.value === "string" ? node.value : undefined);
const nameOf = (node) => node?.name ?? literal(node);
const fromLibrary = (node) => TAKES_LIBRARY.test(literal(node) ?? "");

function namesTaken(file, text) {
  const names = [];
  walk(parseSync(file, text).program, (node) => {
    if (node.type === "ImportDeclaration" && fromLibrary(node.source)) {
      names.push(...node.specifiers.filter((one) => one.type === "ImportSpecifier").map((one) => nameOf(one.imported)));
    } else if (node.type === "ExportNamedDeclaration" && fromLibrary(node.source)) {
      names.push(...node.specifiers.map((one) => nameOf(one.local)));
    } else if (node.type === "VariableDeclarator") {
      names.push(...destructured(node.id, node.init));
    }
  });
  return names;
}

function destructured(pattern, value) {
  if (value?.type !== "AwaitExpression") return [];
  const awaited = value.argument;
  if (pattern.type === "ArrayPattern" && awaited.type === "CallExpression") {
    const imports = awaited.arguments[0]?.elements ?? [];
    return pattern.elements.flatMap((element, at) => (element === null ? [] : keysTaken(element, imports[at])));
  }
  return keysTaken(pattern, awaited);
}

function keysTaken(pattern, imported) {
  if (pattern.type !== "ObjectPattern" || imported?.type !== "ImportExpression" || !fromLibrary(imported.source)) return [];
  return pattern.properties.filter((property) => property.type === "Property").map((property) => nameOf(property.key));
}

function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const each of node) walk(each, visit);
    return;
  }
  if (node === null || typeof node !== "object") return;
  if (typeof node.type === "string") visit(node);
  for (const child of Object.values(node)) walk(child, visit);
}

function workNames(root) {
  const library = path.join(root, LIBRARY);
  let exported;
  try {
    exported = JSON.parse(readFileSync(path.join(library, "package.json"), "utf8")).exports ?? {};
  } catch {
    return new Set();
  }
  const exportsOf = exportReader(path.join(library, "src", "work"));
  const entries = Object.values(exported).flatMap((target) => (typeof target === "string" ? [path.resolve(library, target)] : []));
  return new Set(entries.flatMap((entry) => [...exportsOf(entry)].filter(([, isWork]) => isWork).map(([name]) => name)));
}

function exportReader(workFolder) {
  const read = new Map();
  const exportsOf = (file) => {
    let names = read.get(file);
    if (names !== undefined) return names;
    read.set(file, (names = new Map()));
    if (!existsSync(file)) return names;
    const inWork = !path.relative(workFolder, file).startsWith("..");
    const body = parseSync(file, readFileSync(file, "utf8")).program.body;
    const imports = new Map(body.filter((node) => node.type === "ImportDeclaration").flatMap((node) => node.specifiers.map((one) => [one.local.name, { source: literal(node.source), name: nameOf(one.imported) }])));
    const isWorkFrom = (source, name) => {
      const target = source?.startsWith(".") ? resolved(file, source) : undefined;
      return target !== undefined && exportsOf(target).get(name) === true;
    };
    const add = (name, isWork) => names.set(name, inWork || isWork || names.get(name) === true);
    for (const node of body) {
      if (node.type === "ExportNamedDeclaration") {
        if (node.declaration !== null) for (const name of declared(node.declaration)) add(name, false);
        for (const one of node.specifiers) {
          const local = nameOf(one.local);
          const via = node.source === null ? imports.get(local) : { source: literal(node.source), name: local };
          add(nameOf(one.exported), via !== undefined && isWorkFrom(via.source, via.name));
        }
      } else if (node.type === "ExportAllDeclaration") {
        const source = literal(node.source);
        const target = source.startsWith(".") ? resolved(file, source) : undefined;
        if (target !== undefined) for (const [name, isWork] of exportsOf(target)) add(name, isWork);
      }
    }
    return names;
  };
  return exportsOf;
}

function declared(declaration) {
  if (declaration.type === "VariableDeclaration") return declaration.declarations.map((one) => one.id.name);
  return [declaration.id.name];
}

function resolved(from, specifier) {
  const written = path.resolve(path.dirname(from), specifier);
  return [written, written.replace(/\.js$/, ".ts"), `${written}.ts`, path.join(written, "index.ts")].find((file) => existsSync(file) && statSync(file).isFile());
}
