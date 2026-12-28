export const runHolds = [{ name: "heavy-run lock", take: async (options) => (await import("./heavy-lock.mjs")).acquireHeavyLock(options) }];
