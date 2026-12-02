export interface Timers {
  now(): number;
  every(ms: number, run: () => void): () => void;
}

export const pageTimers: Timers = {
  now: () => Date.now(),
  every(ms, run) {
    const handle = setInterval(run, ms);
    return () => clearInterval(handle);
  },
};
