import type { Library } from "@storytree/library";

import type { NodeFunction } from "./functions.js";

export type Describer = (batch: readonly { readonly id: string; readonly code: string }[]) => Promise<ReadonlyMap<string, string>>;

export interface DescribeResult {
  readonly asked: number;
  readonly described: number;
  readonly failures: readonly string[];
}

export interface DescribeOptions {
  readonly model?: string;
  readonly batchSize?: number;
  readonly maxChars?: number;
  readonly concurrency?: number;
}

export async function describeFunctions(
  library: Pick<Library, "functionDescriptions" | "recordFunctionDescriptions">,
  functions: readonly NodeFunction[],
  describer: Describer,
  options: DescribeOptions = {},
): Promise<DescribeResult> {
  const { model = "claude-haiku-4-5", batchSize = 115, maxChars = 3000, concurrency = 3 } = options;
  const distinct = [...new Map(functions.map((each) => [each.hash, each])).values()];
  const known = await library.functionDescriptions(distinct.map(({ hash }) => hash));
  const lacking = distinct.filter(({ hash }) => !known.has(hash));
  const batches: NodeFunction[][] = [];
  for (let start = 0; start < lacking.length; start += batchSize) batches.push(lacking.slice(start, start + batchSize));

  const failures: string[] = [];
  let described = 0;
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < batches.length) {
      const batch = batches[next++]!;
      const sent = batch.map((each, index) => ({ id: `f${index}`, code: each.code.slice(0, maxChars) }));
      try {
        const answers = await describer(sent);
        const written = batch.flatMap(({ hash }, index) => {
          const description = answers.get(sent[index]!.id);
          return description === undefined ? [] : [{ hash, description, model }];
        });
        await library.recordFunctionDescriptions(written);
        described += written.length;
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, batches.length) }, worker));
  return { asked: lacking.length, described, failures };
}
