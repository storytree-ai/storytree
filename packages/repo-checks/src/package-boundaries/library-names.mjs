import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { parseSync } from "oxc-parser";

const LIBRARY = "packages/library";
const GROUPS = ["packages", "apps", "factory/plugins"];
const SOURCE_FILE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const TAKES_LIBRARY = /^@storytree\/library(?:\/|$)/;
const NOT_SOURCE = /^(?:node_modules|dist|\..*)$/;
const FUNCTION = /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
const OPENS_SCOPE = /^(?:Program|BlockStatement|StaticBlock|TSModuleBlock|SwitchStatement|ForStatement|ForInStatement|ForOfStatement|CatchClause|FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/;
const WRAPPER = /^(?:ParenthesizedExpression|TSAsExpression|TSSatisfiesExpression|TSNonNullExpression|TSTypeAssertion)$/;

export function libraryNameProblems(root, rules) {
  const asked = rules.map((rule) => {
    const handed = keptNames(root, rule.folder);
    return { ...rule, handed, names: new Set([...handed.values()].flat()), problems: new Set() };
  });
  const handed = new Map();
  for (const rule of asked) for (const [entry, names] of rule.handed) handed.set(entry, [...(handed.get(entry) ?? []), ...names]);
  for (const file of GROUPS.flatMap((group) => sourceFiles(root, group))) {
    const refusing = asked.filter(({ owner }) => ![LIBRARY, owner].some((exempt) => file.startsWith(`${exempt}/`)));
    if (refusing.length === 0) continue;
    const text = readFileSync(path.join(root, file), "utf8");
    if (!text.includes("@storytree/library")) continue;
    for (const name of namesTaken(file, text, handed)) {
      for (const { names, kept, door, problems } of refusing) {
        if (names.has(name)) problems.add(`${file} takes ${name} from The library's ${kept}: take it through ${door} instead`);
      }
    }
  }
  return asked.flatMap(({ problems }) => [...problems].sort());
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

const literal = (node) => (node?.type === "Literal" ? node.value : undefined);
const nameOf = (node) => node?.name ?? literal(node);
const fromLibrary = (node) => TAKES_LIBRARY.test(literal(node) ?? "");

const librarySource = (node) => (fromLibrary(node) ? node.value : undefined);
const imported = (node) => (node?.type === "ImportExpression" ? librarySource(node.source) : undefined);
const unwrapped = (node) => (WRAPPER.test(node?.type) ? unwrapped(node.expression) : node);

function awaited(node) {
  const value = unwrapped(node);
  return value?.type === "AwaitExpression" ? unwrapped(value.argument) : undefined;
}

function importsGathered(node) {
  const value = awaited(node);
  return value?.type === "CallExpression" ? (value.arguments[0]?.elements ?? []) : [];
}

function thenOf(node) {
  if (node.type !== "CallExpression" || node.callee.type !== "MemberExpression" || node.callee.property.name !== "then") return undefined;
  const source = imported(unwrapped(node.callee.object));
  const callback = unwrapped(node.arguments[0]);
  return source !== undefined && FUNCTION.test(callback?.type) ? { source, callback } : undefined;
}

function keysTaken(pattern) {
  if (pattern?.type !== "ObjectPattern") return [];
  return pattern.properties.map((property) => nameOf(property.key));
}

function namesTaken(file, text, handed) {
  const names = [];
  const thenned = new Map();
  const namespaceOf = (node, scope) => {
    const value = unwrapped(node);
    return value?.type === "Identifier" ? scope.lookup(value.name) : imported(awaited(value));
  };
  const taken = (node, scope) => {
    switch (node.type) {
      case "ImportDeclaration":
        return fromLibrary(node.source) ? node.specifiers.map((one) => nameOf(one.imported)) : [];
      case "ExportNamedDeclaration":
        return fromLibrary(node.source) ? node.specifiers.map((one) => nameOf(one.local)) : [];
      case "ExportAllDeclaration":
        return handed.get(librarySource(node.source)) ?? [];
      case "MemberExpression":
        return namespaceOf(node.object, scope) === undefined ? [] : [node.computed ? literal(node.property) : node.property.name];
      case "TSQualifiedName":
        return namespaceOf(node.left, scope) === undefined ? [] : [node.right.name];
      case "TSImportType": {
        let first = node.qualifier;
        while (first?.type === "TSQualifiedName") first = first.left;
        return fromLibrary(node.source) && first ? [first.name] : [];
      }
      case "VariableDeclarator": {
        if (node.id.type === "ArrayPattern") {
          const imports = importsGathered(node.init);
          return node.id.elements.flatMap((element, at) => (imported(imports[at]) === undefined ? [] : keysTaken(element)));
        }
        return namespaceOf(node.init, scope) === undefined ? [] : keysTaken(node.id);
      }
      default:
        return [];
    }
  };
  const visit = (node, scope) => {
    if (Array.isArray(node)) {
      for (const each of node) visit(each, scope);
      return;
    }
    if (node === null || typeof node !== "object") return;
    let inner = scope;
    const then = thenOf(node);
    if (then !== undefined) {
      thenned.set(then.callback, then.source);
      names.push(...keysTaken(then.callback.params[0]));
    }
    if (OPENS_SCOPE.test(node.type)) inner = scopeWithin(scope, bindings(node, thenned.get(node)));
    names.push(...taken(node, inner));
    for (const child of Object.values(node)) visit(child, inner);
  };
  visit(parseSync(file, text).program, scopeWithin(undefined, []));
  return names;
}

function scopeWithin(outer, declared) {
  const own = new Map(declared);
  return { lookup: (name) => (own.has(name) ? own.get(name) : outer?.lookup(name)) };
}

function bindings(node, handedToThen) {
  if (FUNCTION.test(node.type)) {
    const [first, ...rest] = node.params;
    const given = first?.type === "Identifier" ? [[first.name, handedToThen]] : patternNames(first);
    return [...(node.id ? [[node.id.name]] : []), ...given, ...rest.flatMap(patternNames)];
  }
  if (node.type === "CatchClause") return patternNames(node.param);
  if (node.type === "SwitchStatement") return node.cases.flatMap((each) => each.consequent).flatMap(statementBindings);
  return [node.body, node.init, node.left].flat().flatMap(statementBindings);
}

function statementBindings(statement) {
  const declaration = statement?.declaration ?? statement;
  switch (declaration?.type) {
    case "ImportDeclaration":
      return declaration.specifiers.map((one) => [one.local.name, one.type === "ImportNamespaceSpecifier" ? librarySource(declaration.source) : undefined]);
    case "VariableDeclaration":
      return declaration.declarations.flatMap(declaratorBindings);
    case "FunctionDeclaration":
    case "ClassDeclaration":
      return [[declaration.id?.name]];
    default:
      return [];
  }
}

function declaratorBindings({ id, init }) {
  if (id.type === "Identifier") return [[id.name, imported(awaited(init))]];
  if (id.type !== "ArrayPattern") return patternNames(id);
  const imports = importsGathered(init);
  return id.elements.flatMap((element, at) => (element?.type === "Identifier" ? [[element.name, imported(imports[at])]] : patternNames(element)));
}

function patternNames(pattern) {
  switch (pattern?.type) {
    case "Identifier":
      return [[pattern.name]];
    case "ObjectPattern":
      return pattern.properties.flatMap((property) => patternNames(property.type === "Property" ? property.value : property.argument));
    case "ArrayPattern":
      return pattern.elements.flatMap(patternNames);
    case "AssignmentPattern":
      return patternNames(pattern.left);
    case "RestElement":
      return patternNames(pattern.argument);
    default:
      return [];
  }
}

function keptNames(root, folder) {
  const library = path.join(root, LIBRARY);
  let exported;
  try {
    exported = JSON.parse(readFileSync(path.join(library, "package.json"), "utf8")).exports ?? {};
  } catch {
    return new Map();
  }
  const exportsOf = exportReader(path.join(library, "src", folder));
  const keptAt = (target) => [...exportsOf(path.resolve(library, target))].filter(([, isKept]) => isKept).map(([name]) => name);
  return new Map(Object.entries(exported).flatMap(([subpath, target]) => {
    const file = target?.import ?? target?.default ?? target;
    return typeof file === "string" ? [[path.posix.join("@storytree/library", subpath), keptAt(file)]] : [];
  }));
}

function exportReader(keptFolder) {
  const read = new Map();
  const exportsOf = (file) => {
    let names = read.get(file);
    if (names !== undefined) return names;
    read.set(file, (names = new Map()));
    if (!existsSync(file)) return names;
    const inFolder = !path.relative(keptFolder, file).startsWith("..");
    const body = parseSync(file, readFileSync(file, "utf8")).program.body;
    const imports = new Map(body.filter((node) => node.type === "ImportDeclaration").flatMap((node) => node.specifiers.map((one) => [one.local.name, { source: literal(node.source), name: nameOf(one.imported) }])));
    const isKeptFrom = (source, name) => {
      const target = source?.startsWith(".") ? resolved(file, source) : undefined;
      return target !== undefined && exportsOf(target).get(name) === true;
    };
    const add = (name, isKept) => names.set(name, inFolder || isKept || names.get(name) === true);
    for (const node of body) {
      if (node.type === "ExportNamedDeclaration") {
        if (node.declaration !== null) for (const name of declared(node.declaration)) add(name, false);
        for (const one of node.specifiers) {
          const local = nameOf(one.local);
          const via = node.source === null ? imports.get(local) : { source: literal(node.source), name: local };
          add(nameOf(one.exported), via !== undefined && isKeptFrom(via.source, via.name));
        }
      } else if (node.type === "ExportAllDeclaration") {
        const source = literal(node.source);
        const target = source.startsWith(".") ? resolved(file, source) : undefined;
        const held = target === undefined ? [] : [...exportsOf(target)];
        if (node.exported === null) for (const [name, isKept] of held) add(name, isKept);
        else add(nameOf(node.exported), held.some(([, isKept]) => isKept));
      }
    }
    return names;
  };
  return exportsOf;
}

function declared(declaration) {
  if (declaration.type === "VariableDeclaration") return declaration.declarations.flatMap((one) => patternNames(one.id).map(([name]) => name));
  return [declaration.id.name];
}

function resolved(from, specifier) {
  const written = path.resolve(path.dirname(from), specifier);
  return [written, written.replace(/\.js$/, ".ts"), `${written}.ts`, path.join(written, "index.ts")].find((file) => existsSync(file) && statSync(file).isFile());
}
