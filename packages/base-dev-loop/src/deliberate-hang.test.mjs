import { test } from "node:test";

const onWindowsCi = process.platform === "win32" && Boolean(process.env.CI);

test("temporary · a deliberately hung unit, for increment_5d3de2503a7a's proof", { skip: !onWindowsCi && "platform:win32: hangs on a Windows CI runner only, on purpose" }, () => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10 * 60_000);
});
