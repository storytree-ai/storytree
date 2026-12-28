export const OUT_OF_TIME = "the report's time ran out first";

export const OUT_OF_TIME_AFTER_CHANGED = "the report's time ran out first; it survived the change's own tests that reach its file";

export const OUT_OF_TIME_AFTER_OWN = "the report's time ran out first; it survived the tests in its own package that ran its line";

export const OUT_OF_TIME_AFTER_EARLIER = "the report's time ran out first; it survived the earlier tests that ran against it";

export function survivedSomeTests(why: string): boolean {
  return why.includes("it survived the ");
}
