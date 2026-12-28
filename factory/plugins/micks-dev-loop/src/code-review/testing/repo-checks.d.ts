declare module "@storytree/repo-checks/capability-list" {
  export function checkBranch(input: {
    root: string;
    env: Record<string, string>;
    reach: (read: (library: import("@storytree/library").Library, at: Pick<import("@storytree/library").Storytree, "ownDatabase">) => Promise<unknown>) => Promise<unknown>;
    changedFiles: (root: string) => string[];
  }): Promise<{ code: number; out: string[]; err: string[] }>;
}
