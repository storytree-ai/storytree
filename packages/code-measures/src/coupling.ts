import { kindOf, parsed, walk, type Node, type SourceText } from "./source.js";

export interface WorkspacePackage {
  readonly folder: string;
  readonly root: string;
  readonly name: string;
  readonly manifest: Readonly<Record<string, unknown>>;
  readonly files: readonly SourceText[];
}

export interface CouplingReading {
  readonly dependencies: readonly string[];
  readonly dependents: readonly string[];
  readonly instability: number | null;
}

export function specifiersOf(file: SourceText): string[] {
  const { program } = parsed(file);
  if (program === undefined) return [];
  const found: string[] = [];
  for (const node of walk(program)) {
    const source = node.source as Node | null | undefined;
    if ((node.type === "ImportDeclaration" || node.type === "ExportAllDeclaration" || node.type === "ExportNamedDeclaration") && source?.type === "StringLiteral") found.push(source.value as string);
    else if (node.type === "CallExpression" && (node.callee as Node).type === "Import") {
      const first = (node.arguments as Node[])[0];
      if (first?.type === "StringLiteral") found.push(first.value as string);
    } else if (node.type === "TSExternalModuleReference") found.push((node.expression as Node).value as string);
    else if (node.type === "TSImportType" && (node.argument as Node | undefined)?.type === "StringLiteral") found.push((node.argument as Node).value as string);
  }
  return found;
}

function packageNamed(specifier: string, workspace: readonly WorkspacePackage[]): WorkspacePackage | undefined {
  return workspace.find((pkg) => specifier === pkg.name || specifier.startsWith(`${pkg.name}/`));
}

function importedBy(files: readonly SourceText[], workspace: readonly WorkspacePackage[]): Set<WorkspacePackage> {
  const used = new Set<WorkspacePackage>();
  for (const file of files) {
    if (kindOf(file) !== "source") continue;
    for (const specifier of specifiersOf(file)) {
      const pkg = packageNamed(specifier, workspace);
      if (pkg !== undefined) used.add(pkg);
    }
  }
  return used;
}

export function couplingOf(roots: readonly string[], workspace: readonly WorkspacePackage[]): CouplingReading {
  const own = new Set(roots);
  const ours = workspace.filter((pkg) => own.has(pkg.root));
  const dependencies = [...importedBy(ours.flatMap((pkg) => pkg.files), workspace)].filter((pkg) => !own.has(pkg.root)).map((pkg) => pkg.folder).sort();
  const names = ours.map((pkg) => pkg.name);
  const dependents = workspace
    .filter((pkg) => !own.has(pkg.root))
    .filter((pkg) => [...importedBy(pkg.files.filter((file) => names.some((name) => file.text.includes(name))), ours)].length > 0)
    .map((pkg) => pkg.folder)
    .sort();
  const total = dependencies.length + dependents.length;
  return { dependencies, dependents, instability: total === 0 ? null : dependencies.length / total };
}

function entriesOf(exports: unknown): string[] {
  if (typeof exports === "string") return [exports];
  if (Array.isArray(exports)) return exports.flatMap(entriesOf);
  if (typeof exports === "object" && exports !== null) return Object.values(exports).flatMap(entriesOf);
  return [];
}

export function resolve(from: string, specifier: string, byPath: ReadonlyMap<string, SourceText>): SourceText | undefined {
  const base = joinPath(from.slice(0, from.lastIndexOf("/") + 1), specifier);
  const stem = base.replace(/\.[cm]?jsx?$/, "");
  const tries = [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${stem}.cts`, `${stem}.js`, `${stem}.jsx`, `${stem}.mjs`, `${stem}.cjs`, `${base}/index.ts`, `${base}/index.tsx`, `${base}/index.js`];
  for (const path of tries) {
    const found = byPath.get(path);
    if (found !== undefined) return found;
  }
  return undefined;
}

function joinPath(folder: string, relative: string): string {
  const parts: string[] = [];
  for (const part of `${folder}${relative}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

const nameOf = (node: Node): string => (node.type === "StringLiteral" ? (node.value as string) : (node.name as string));

function exportedNames(file: SourceText, byPath: ReadonlyMap<string, SourceText>, seen: Set<string>, withDefault: boolean): Set<string> {
  const names = new Set<string>();
  if (seen.has(file.path)) return names;
  seen.add(file.path);
  const { program } = parsed(file);
  for (const node of (program?.body as Node[] | undefined) ?? []) {
    const source = (node.source as Node | null | undefined)?.value as string | undefined;
    if (node.type === "ExportAllDeclaration") {
      const exported = node.exported as Node | null | undefined;
      if (exported) names.add(nameOf(exported));
      else if (source?.startsWith(".")) {
        const target = resolve(file.path, source, byPath);
        if (target !== undefined) for (const name of exportedNames(target, byPath, seen, false)) names.add(name);
      }
    } else if (node.type === "ExportNamedDeclaration") {
      for (const specifier of (node.specifiers as Node[]) ?? []) names.add(nameOf(specifier.exported as Node));
      const declaration = node.declaration as Node | null | undefined;
      if (declaration) for (const name of declaredNames(declaration)) names.add(name);
    } else if (node.type === "ExportDefaultDeclaration" || node.type === "TSExportAssignment") {
      if (withDefault) names.add("default");
    } else if (node.type === "TSImportEqualsDeclaration" && node.isExport === true) names.add((node.id as Node).name as string);
  }
  seen.delete(file.path);
  if (!withDefault) names.delete("default");
  return names;
}

function declaredNames(declaration: Node): string[] {
  if (declaration.type === "VariableDeclaration") return (declaration.declarations as Node[]).flatMap((one) => bound(one.id as Node));
  const id = declaration.id as Node | null | undefined;
  return id?.type === "Identifier" ? [id.name as string] : [];
}

function bound(pattern: Node | null | undefined): string[] {
  switch (pattern?.type) {
    case "Identifier":
      return [pattern.name as string];
    case "ObjectPattern":
      return (pattern.properties as Node[]).flatMap((property) => bound((property.type === "RestElement" ? property.argument : property.value) as Node));
    case "ArrayPattern":
      return (pattern.elements as (Node | null)[]).flatMap(bound);
    case "RestElement":
      return bound(pattern.argument as Node);
    case "AssignmentPattern":
      return bound(pattern.left as Node);
    default:
      return [];
  }
}

export function publicSurfaceOf(pkg: WorkspacePackage): number {
  const byPath = new Map(pkg.files.map((file) => [file.path, file]));
  const names = new Set<string>();
  for (const entry of new Set(entriesOf(pkg.manifest.exports))) {
    const file = byPath.get(joinPath(`${pkg.root}/`, entry));
    if (file === undefined) continue;
    for (const name of exportedNames(file, byPath, new Set(), true)) names.add(name);
  }
  return names.size;
}
