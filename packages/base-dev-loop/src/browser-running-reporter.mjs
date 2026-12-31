import { appendFileSync } from "node:fs";

function write(entry) {
  const file = process.env.STORYTREE_TEST_RUNNING;
  if (file) appendFileSync(file, `${JSON.stringify({ ...entry, at: Date.now() })}\n`);
}

const named = (test) => ({ file: test.location.file, name: test.title, id: test.id, nesting: 0 });
const suitesOf = (test) => test.titlePath().slice(3, -1);
const fullNameOf = (test) => [...suitesOf(test), test.title].join(" › ");

export default class RunningReporter {
  began = false;
  errored = false;

  printsToStdio() {
    return false;
  }

  onError() {
    this.errored = true;
  }

  onTestBegin(test) {
    this.began = true;
    write({ event: "start", ...named(test), shown: fullNameOf(test) });
  }

  onTestEnd(test, result) {
    const outcome = result.status === "skipped"
      ? { skipped: true }
      : { fullName: fullNameOf(test), suite: false, ms: result.duration, passed: result.status === test.expectedStatus, timeout: result.status === "timedOut" };
    write({ event: "end", ...named(test), suites: suitesOf(test), ...outcome });
  }

  onEnd() {
    if (this.errored && !this.began) write({ event: "load-failure" });
  }
}
