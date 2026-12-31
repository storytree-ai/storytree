import { writeFileSync } from "node:fs";

import type { FullConfig, Reporter, Suite, TestCase, TestError } from "@playwright/test/reporter";

const COLOUR = /\u001b\[[0-9;]*m/g;
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g;
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };

const escaped = (text: string) => text.replace(COLOUR, "").replace(NOT_XML, "").replace(/[&<>"]/g, character => ENTITIES[character]!);

const testcase = (name: string, file: string, inside: string) => `<testcase name="${escaped(name)}" file="${escaped(file)}">${inside}</testcase>`;

const failure = (message: string, body: string) => `<failure type="testCodeFailure" message="${escaped(message)}">${escaped(body)}</failure>`;

export class HealthReporter implements Reporter {
  private testDir = "";
  private suite: Suite | undefined;
  private readonly errors: TestError[] = [];

  private readonly options: { readonly outputFile: string; readonly files?: readonly string[] };

  constructor(options: { readonly outputFile: string; readonly files?: readonly string[] }) {
    this.options = options;
  }

  onBegin(config: FullConfig, suite: Suite): void {
    this.testDir = config.rootDir;
    this.suite = suite;
  }

  onError(error: TestError): void {
    if (!error.message?.includes("No tests found")) this.errors.push(error);
  }

  printsToStdio(): boolean {
    return false;
  }

  onEnd(): void {
    const ran = (this.suite?.allTests() ?? []).filter(test => test.results.length > 0);
    const rows = ran.length > 0 ? [...ran.map(row), ...this.errors.map(error => this.outside(error))] : this.errors.map(error => this.unloaded(error));
    writeFileSync(this.options.outputFile, `<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n${rows.join("\n")}\n</testsuites>\n`);
  }

  private outside(error: TestError): string {
    return testcase("an error outside any test", this.testDir, failure(error.message ?? error.value ?? "", error.stack ?? ""));
  }

  private unloaded(error: TestError): string {
    const said = (error.message ?? error.value ?? "").replace(COLOUR, "");
    const named = [error.location?.file, /imported from (.+\.browser\.test\.ts)/.exec(said)?.[1]].find(path => path?.endsWith(".browser.test.ts"));
    const file = named ?? (this.options.files?.length === 1 ? this.options.files[0] : undefined);
    return testcase(file ?? "a browser test file that did not load", file ?? this.testDir,
      failure("test failed", `${said}\ncause: 'test failed',\n  exitCode: 1,\n  signal: null`));
  }
}

function row(test: TestCase): string {
  const result = test.results.at(-1)!;
  const outcome = test.outcome();
  const reason = [...test.annotations, ...result.annotations].find(({ type }) => type === "skip" || type === "fixme")?.description;
  const inside = outcome === "skipped" ? `<skipped message="${escaped(reason ?? "")}"/>`
    : outcome === "unexpected" ? failure(result.error?.message ?? result.status, result.error?.stack ?? "")
      : "";
  const suites = test.titlePath().slice(3, -1);
  return suites.reduceRight((within, name) => `<testsuite name="${escaped(name)}">${within}</testsuite>`, testcase(test.title, test.location.file, inside));
}
