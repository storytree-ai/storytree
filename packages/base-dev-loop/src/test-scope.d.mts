export interface WorkspacePackage {
  name: string;
  dir: string;
  deps: string[];
}

export type Workspace = WorkspacePackage[] & { rootDeps?: string[]; renderer?: string[] };

export type ScopeDecision =
  | { mode: "full"; reason: string }
  | { mode: "affected"; dirs: string[]; reason: string }
  | { mode: "graph"; dirs: string[]; select: Record<string, string[]>; reason: string };

export interface ImportGraph {
  tests: { file: string; dir: string; nodes: Map<string, string> }[];
  harness: Map<string, string> | undefined;
}

export declare const WORKSPACE_ROOTS: readonly string[];
export declare function inWorkspace(file: string): boolean;
export declare function readWorkspace(root: string): Workspace;
export declare function classify(files: readonly string[], workspace: Workspace): ScopeDecision;
export declare function readImportGraph(root: string, workspace: Workspace, options?: { harness?: string }): ImportGraph;
export declare function classifyGraph(files: readonly string[], workspace: Workspace, graph: ImportGraph): ScopeDecision;
export declare function testScope(options: { flags: { graph?: boolean; package?: boolean }; env: Record<string, string | undefined> }): "graph" | "package";
