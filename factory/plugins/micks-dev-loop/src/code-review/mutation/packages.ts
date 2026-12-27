import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { WORKSPACE_ROOTS } from "@storytree/base-dev-loop/test-scope";

const IN_PACKAGE = new RegExp(`^((?:${WORKSPACE_ROOTS.join("|")})/[^/]+)/`);

export interface PackageNode {
  readonly folder: string;
  readonly name: string;
  readonly deps: readonly string[];
}

export function folderOf(file: string): string | undefined {
  return IN_PACKAGE.exec(file.replace(/\\/g, "/"))?.[1];
}

export class PackageGraph {
  readonly #byName = new Map<string, PackageNode>();
  readonly #users = new Map<string, string[]>();

  constructor(nodes: readonly PackageNode[]) {
    for (const node of nodes) {
      this.#byName.set(node.name, node);
      this.#users.set(node.folder, []);
    }
    for (const node of nodes) for (const dep of node.deps) {
      const used = this.#byName.get(dep);
      if (used !== undefined && used.folder !== node.folder) this.#users.get(used.folder)!.push(node.folder);
    }
  }

  downstream(folders: Iterable<string>): Set<string> {
    const own = new Set(folders);
    const seen = new Set<string>();
    const stack = [...own];
    while (stack.length > 0) for (const user of this.#users.get(stack.pop()!) ?? []) if (!seen.has(user)) {
      seen.add(user);
      stack.push(user);
    }
    for (const folder of own) seen.delete(folder);
    return seen;
  }
}

export function readPackages(root: string): PackageNode[] {
  const nodes: PackageNode[] = [];
  for (const top of WORKSPACE_ROOTS) {
    let entries: string[];
    try {
      entries = readdirSync(path.join(root, top));
    } catch {
      continue;
    }
    for (const entry of entries.sort()) {
      const folder = `${top}/${entry}`;
      let json: { name?: string; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      try {
        json = JSON.parse(readFileSync(path.join(root, folder, "package.json"), "utf8"));
      } catch {
        continue;
      }
      if (json.name === undefined) continue;
      nodes.push({ folder, name: json.name, deps: Object.keys({ ...json.dependencies, ...json.devDependencies }) });
    }
  }
  return nodes;
}
