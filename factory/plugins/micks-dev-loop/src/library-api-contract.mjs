import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parse } from "@babel/parser";
import { branchTree, currentBranch } from "@storytree/repo-checks/capability-list";

import { changedIn } from "./owner-applies.mjs";
import { reach } from "./reach.mjs";

const API_TEST = "packages/library/src/door/api/library-api.test.ts";
const CONTRACT = "contract_4386bc47532c";

function members(node, object, property) {
  return node?.type === "MemberExpression" && !node.computed && node.object.type === "Identifier" && node.object.name === object && node.property.type === "Identifier" && node.property.name === property;
}

function deepEqual(node, surface) {
  return node.type === "CallExpression" && members(node.callee, "assert", "deepEqual") && node.arguments[0]?.type === "CallExpression" && node.arguments[0].callee.type === "Identifier" && node.arguments[0].callee.name === "surface" && node.arguments[0].arguments.length === 1 && node.arguments[0].arguments[0].type === "Identifier" && node.arguments[0].arguments[0].name === surface;
}

function strings(array) {
  if (array?.type !== "ArrayExpression" || !array.elements.every((entry) => entry?.type === "StringLiteral")) throw new Error("a pinned API list is not an array containing only strings");
  return array.elements.map((entry) => entry.value);
}

function only(found, description) {
  if (found.length !== 1) throw new Error(`expected exactly one ${description}, found ${found.length}`);
  return found[0];
}

function syntaxNodes(source) {
  const ast = parse(source, { sourceType: "module", plugins: ["typescript"] });
  const found = [];
  const visit = (value) => {
    if (value === null || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (typeof value.type === "string") found.push(value);
    for (const entry of Object.values(value)) visit(entry);
  };
  visit(ast);
  return found;
}

function projectApiAssertion(node) {
  const expected = node.arguments[1];
  return node.arguments.length === 2 && expected?.type === "CallExpression" && expected.arguments.length === 0 && expected.callee.type === "MemberExpression" && !expected.callee.computed && expected.callee.property.type === "Identifier" && expected.callee.property.name === "sort" && expected.callee.object.type === "ArrayExpression" && expected.callee.object.elements.length === 1 && expected.callee.object.elements[0].type === "SpreadElement" && expected.callee.object.elements[0].argument.type === "Identifier" && expected.callee.object.elements[0].argument.name === "LIBRARY_API";
}

export function pinnedLibraryApi(source) {
  const nodes = syntaxNodes(source);
  const declaration = (name) => only(nodes.filter((node) => node.type === "VariableDeclarator" && node.id.type === "Identifier" && node.id.name === name), `${name} declaration`);
  const runtimeExports = strings(declaration("RUNTIME_EXPORTS").init);
  const projectLibraryMethods = strings(declaration("LIBRARY_API").init);
  const connection = only(nodes.filter((node) => deepEqual(node, "storytree")), "surface(storytree) assertion");
  const project = only(nodes.filter((node) => deepEqual(node, "lib")), "surface(lib) assertion");
  if (!projectApiAssertion(project)) throw new Error("the surface(lib) assertion no longer pins LIBRARY_API");
  return { runtimeExports, connectionMethods: strings(connection.arguments[1]), projectLibraryMethods };
}

export function libraryApiReport(source, title) {
  const pinned = pinnedLibraryApi(source);
  const names = [...new Set(Object.values(pinned).flat())];
  const missing = names.filter((name) => typeof title !== "string" || !title.includes(`\`${name}\``));
  if (missing.length > 0) return { code: 1, missing, error: `Contract 7.3 does not name every API its test pins: ${missing.map((name) => `\`${name}\``).join(", ")}. Queue the branch increment's edit to contract 7.3 naming each one.` };
  return { code: 0, missing: [], text: "contract 7.3 names every API its test pins" };
}

export function libraryApiFor(root, changed) {
  try {
    const files = changed(root).map((file) => file.replaceAll("\\", "/"));
    return files.includes(API_TEST) ? { run: true, reason: `${API_TEST} changed` } : { run: false, reason: `${API_TEST} is unchanged` };
  } catch {
    return { run: true, reason: "Git cannot say what this branch changes; checking conservatively" };
  }
}

function contractTitle(tree) {
  if (tree === null || typeof tree !== "object" || !Array.isArray(tree.stories)) throw new Error("the project tree has no stories list");
  const contracts = tree.stories.flatMap((story) => story.capabilities?.flatMap((capability) => capability.contracts?.filter((contract) => contract.id === CONTRACT) ?? []) ?? []);
  return only(contracts, CONTRACT).title;
}

export async function checkLibraryApiContract(root, withLibrary, say) {
  const decision = libraryApiFor(root, say.changed);
  if (!decision.run) {
    say.log(decision.reason);
    return 0;
  }
  let report;
  try {
    const source = readFileSync(path.join(root, API_TEST), "utf8");
    const branch = currentBranch(root);
    report = await withLibrary(async (library) => libraryApiReport(source, contractTitle(await branchTree(library, branch))));
  } catch (error) {
    report = { code: 1, error: `check:library-api-contract could not read the pinned API or contract 7.3: ${error.message}` };
  }
  if (report === undefined) report = { code: 1, error: "check:library-api-contract could not read contract 7.3 from the library" };
  if (report.text !== undefined) say.log(report.text);
  if (report.error !== undefined) say.error(report.error);
  return report.code;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = process.cwd();
  const changed = await changedIn(root);
  if (process.argv.includes("--when")) console.log(JSON.stringify(libraryApiFor(root, changed)));
  else {
    const { withLibrary } = await reach(root, "@storytree/repo-checks/library-reach");
    process.exitCode = await checkLibraryApiContract(root, (read) => withLibrary(read, "pnpm gate"), { changed, log: console.log, error: console.error });
  }
}
