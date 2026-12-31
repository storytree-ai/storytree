import type { FullConfig, Reporter, Suite, TestCase, TestRun } from "@playwright/test/reporter";

export default class TitlePicker implements Reporter {
  private readonly patterns: readonly RegExp[];

  constructor({ titles }: { titles: readonly string[] }) {
    this.patterns = titles.map(title => {
      const [, source = title, flags] = /^\/(.*)\/([a-z]*)$/.exec(title) ?? [];
      return new RegExp(source, flags);
    });
  }

  printsToStdio(): boolean {
    return false;
  }

  async preprocess({ suite, testRun }: { config: FullConfig; suite: Suite; testRun: TestRun }): Promise<void> {
    for (const test of suite.allTests()) if (!this.picks(test)) testRun.exclude(test);
  }

  private picks(test: TestCase): boolean {
    const [, , , ...names] = test.titlePath();
    return names.some((name, at) => {
      const full = names.slice(0, at + 1).join(" ").trim();
      return this.patterns.some(pattern => pattern.test(name) || pattern.test(full));
    });
  }
}
