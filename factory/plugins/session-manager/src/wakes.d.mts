export interface Wake {
  readonly reason: string;
  readonly at: string;
}

export declare const MANAGER_RUN_LEASE: "session-manager-run";

export declare function wakesDir(runsDir: string): string;

export declare function recordWake(dir: string, wake: Wake): void;

export declare function takeWakes(dir: string): Promise<Wake[]>;
