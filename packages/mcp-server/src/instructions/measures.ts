export interface HabitsCardMeasureReader {
  readonly measure: string;
  readonly version: number;
  sample(at: unknown): Promise<{ value: number; runs: number; spread: number }>;
}

const cardBytes = async () => Buffer.byteLength((await import("./habits.js")).habitsCard(), "utf8");

export const HABITS_CARD_MEASURE_READERS: readonly HabitsCardMeasureReader[] = [
  { measure: "measure_b2c1a8adba99", version: 1, sample: async () => ({ value: await cardBytes(), runs: 1, spread: 0 }) },
];
