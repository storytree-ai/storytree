export interface PoolProject {
  readonly name: string;
  readonly checkout?: string;
}

export declare function poolConfig(where?: { home?: string; env?: NodeJS.ProcessEnv; file?: string }): {
  readonly projects: readonly PoolProject[];
};
