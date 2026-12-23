
export declare const PART: "agent-pool";

export declare const DECLARED: readonly string[];

export declare function agentRunnerEntry(from: "./launch" | "./runner" | "./watch", home?: string, at?: string): string;

export declare function agentRunnerWatcher(home?: string): Promise<unknown>;
