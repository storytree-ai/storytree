import { writeFileSync } from "node:fs";
import type { FullConfig, Reporter, Suite, TestCase, TestError } from "@playwright/test/reporter";

const escaped = (text: string) => text.replace(/\x1b\[[0-9;]*m/g, "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");

export default class HealthReporter implements Reporter {
  private suite: Suite | undefined;
  private readonly unloaded = new Map<string, string>();
  constructor(private readonly options: { outputFile: string }) {}
  onBegin(_config: FullConfig, suite: Suite) { this.suite = suite; }
  onError(error: TestError) {
    const said = `${error.stack ?? ""} ${error.message ?? ""}`.replace(/\x1b\[[0-9;]*m/g, "");
    if (/No tests found/.test(said)) return;
    const from = error.location?.file;
    const named = said.split(/[\s'"]/).map(word => word.replace("file:///", process.platform === "win32" ? "" : "/")).find(word => word.endsWith(".pw.ts"));
    this.unloaded.set(from?.endsWith(".pw.ts") ? from : named ?? "the run", error.message ?? "");
  }
  printsToStdio() { return false; }
  onEnd() {
    const row = (test: TestCase) => {
      const suites = test.titlePath().slice(3, -1), last = test.results.at(-1), reason = test.annotations.concat(last?.annotations ?? []).find(({ type }) => type === "skip" || type === "fixme")?.description ?? "";
      const inside = test.outcome() === "skipped" ? `<skipped type="skipped" message="${escaped(reason)}"/>`
        : test.outcome() === "unexpected" ? `<failure type="testCodeFailure" message="${escaped(last?.error?.message ?? last?.status ?? "")}">${escaped(last?.error?.stack ?? "")}</failure>` : "";
      return `${suites.map(name => `<testsuite name="${escaped(name)}">`).join("")}<testcase name="${escaped(test.title)}" time="${(last?.duration ?? 0) / 1000}" file="${escaped(test.location.file)}">${inside}</testcase>${suites.map(() => "</testsuite>").join("")}`;
    };
    const files = [...this.unloaded].map(([file, message]) => `<testcase name="${escaped(file)}" file="${escaped(file)}"><failure type="testCodeFailure" message="test failed">${escaped(message)}\ncause: 'test failed',\n  exitCode: 1,\n  signal: null</failure></testcase>`);
    writeFileSync(this.options.outputFile, `<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n${[...(this.suite?.allTests() ?? []).map(row), ...files].join("\n")}\n</testsuites>\n`);
  }
}
