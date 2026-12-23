import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import { factoryFolder } from "@storytree/project-and-caller";

export function factoryAt(home: string): string | undefined {
  return unlessUnread(() => factoryFolder(home).folder, undefined);
}

export function sessionFolder(folder: string, factory: string | undefined): string {
  return factory === undefined ? folder : unlessUnread(() => checkoutAround(folder, factory) ?? folder, folder);
}

export function nestedFactoryCheckouts(root: string, factory: string | undefined): string[] {
  if (factory === undefined) return [];
  const holder = path.join(root, ".claude", "worktrees");
  const records = path.join(factory, ".git", "worktrees");
  return unlessUnread(() => readdirSync(records), []).flatMap((name) => unlessUnread(() => {
    const stands = path.dirname(path.resolve(records, name, readFileSync(path.join(records, name, "gitdir"), "utf8").trim()));
    const checkout = path.join(holder, path.basename(stands));
    return realOf(path.dirname(stands)) === realOf(holder) && checkoutAround(checkout, factory) === root ? [checkout] : [];
  }, []));
}

function checkoutAround(folder: string, factory: string): string | undefined {
  const worktree = factoryCheckoutOf(path.join(folder, "x"), factory);
  if (worktree === undefined) return undefined;
  const checkout = path.resolve(worktree, "..", "..", "..");
  const nested = path.dirname(worktree) === path.join(checkout, ".claude", "worktrees") && existsSync(path.join(checkout, ".git"));
  return nested && factoryCheckoutOf(path.join(checkout, "x"), factory) === undefined ? checkout : undefined;
}

function unlessUnread<T>(read: () => T, otherwise: T): T {
  try {
    return read();
  } catch {
    return otherwise;
  }
}

export function gitRootOf(file: string): string | undefined {
  let root = path.dirname(file);
  while (!existsSync(path.join(root, ".git"))) {
    if (path.dirname(root) === root) return undefined;
    root = path.dirname(root);
  }
  return root;
}

export function factoryCheckoutOf(file: string, factory: string): string | undefined {
  const root = gitRootOf(file);
  if (root === undefined) return undefined;
  const home = realOf(factory);
  const dotGit = path.join(root, ".git");
  if (statSync(dotGit).isDirectory()) return realOf(root) === home ? root : undefined;
  const pointed = /^gitdir:(.*)$/m.exec(readFileSync(dotGit, "utf8"))?.[1]?.trim();
  return pointed !== undefined && isWithin(realOf(path.resolve(root, pointed)), path.join(home, ".git", "worktrees")) ? root : undefined;
}

export function realOf(folder: string): string {
  try {
    return realpathSync.native(folder);
  } catch {
    return path.resolve(folder);
  }
}

export function isWithin(file: string, folder: string): boolean {
  const relative = path.relative(path.resolve(folder), file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}
