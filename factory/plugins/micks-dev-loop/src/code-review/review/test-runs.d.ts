declare module "@storytree/base-dev-loop/test-runs" {
  export function readTestRun(root: string, commit: string): readonly { file: string; name: string; suites: string[]; status: "passed" | "failed" | "skipped" }[];
  export function testRunKept(root: string, commit: string): boolean;
}
