import { test } from "node:test";
test("9.8 skipped for its platform", { skip: "platform:win32 only" }, () => {});
test("9.9 failing", () => { throw new Error("wrong <value> & more"); });
