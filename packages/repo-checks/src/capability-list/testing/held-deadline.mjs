const real = globalThis.setTimeout;
const held = Number(process.env.STORYTREE_CAPABILITY_LIST_DEADLINE_MS);
let first = true;

globalThis.setTimeout = (callback, ms, ...args) => {
  if (ms === held && first) {
    first = false;
    process.once("message", () => callback(...args));
    process.channel.unref();
  }
  return real(callback, ms, ...args);
};
