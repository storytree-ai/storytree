declare module "@storytree/repo-checks/capability-list" {
  export function importRewritesOnly(root: string, files: readonly string[], base?: string): Set<string>;
  export function capabilitiesOf(
    root: string,
    files: readonly string[],
    tree: Awaited<ReturnType<import("@storytree/library").Library["projectTree"]>>,
    options?: { readText?(file: string): string | undefined; readBase?(file: string): string | undefined },
  ): Promise<Map<string, string | string[]>>;
  export function unlistedCapabilities(
    owners: ReadonlyMap<string, string | string[]>,
    listed: readonly string[],
    tree: Awaited<ReturnType<import("@storytree/library").Library["projectTree"]>>,
  ): { capability: string; title: string; files: string[] }[];
}
