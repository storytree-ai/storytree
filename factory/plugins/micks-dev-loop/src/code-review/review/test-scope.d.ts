export {};

declare module "@storytree/base-dev-loop/test-scope" {
  export function changedFiles(root: string, base?: string): string[];
}
