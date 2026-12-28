import { createRequire } from "node:module";
const LIB = process.env.TRIAL_LIB === "next" ? "playwright-core-next" : "playwright-core";
export const playwright: any = await import(LIB);
console.log(`TRIAL playwright=${createRequire(import.meta.url)(`${LIB}/package.json`).version} from ${LIB}`);
