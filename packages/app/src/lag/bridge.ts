export interface LagReading {
  name: string;
  response: number;
  longFrames: number;
  longestFrame: number;
  settled: number;
  progress: boolean;
  size?: number;
  frames?: TurnFrames;
  start?: StartStages;
  freeze?: Freeze;
}

export type FreezeInput = { kind: "pointerdown" | "keydown"; ago: number };

export type Freeze = { side: "page"; surface: string; input?: FreezeInput } | { side: "main"; kind: "stall" | "unresponsive" };

export type TurnFrames = { p50: number; p95: number; max: number; over: number };

export type StartStages = { kept: boolean; appReady: number; libraryOpen: number; windowReady: number };

export interface LagBridge {
  recordLag(readings: LagReading[]): Promise<void>;
}

export const LAG_CHANNELS = { recordLag: "storytree:record-lag" } as const;

export const lagPageChannels = [LAG_CHANNELS];
