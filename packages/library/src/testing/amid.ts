import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";

import type { SchemaRecords } from "../records/index.js";

export interface Writing {
  readonly records: SchemaRecords;
}

export type Write<I> = (instance: I) => Promise<unknown>;

export async function instances<I>(library: { another(): Promise<I> }, count: number): Promise<I[]> {
  const opened: I[] = [];
  while (opened.length < count) opened.push(await library.another());
  return opened;
}

export async function amid<I extends Writing>(library: { another(): Promise<I> }, id: string, clear: Write<I>, writes: readonly Write<I>[]): Promise<number> {
  const clearing = await library.another();
  const writers = await instances(library, writes.length);
  const outsideTheClear = AsyncLocalStorage.snapshot();
  const started: Promise<unknown>[] = [];
  let holding = 0;

  const inOneWrite = clearing.records.inOneWrite.bind(clearing.records);
  clearing.records.inOneWrite = (work, signal) =>
    inOneWrite(async () => {
      holding += 1;
      try {
        return await work();
      } finally {
        holding -= 1;
      }
    }, signal);

  const startNext = async (): Promise<void> => {
    const next = started.length;
    if (next >= writes.length) return;
    const writer = writers[next]!;
    let ask!: () => void;
    const asked = new Promise<void>((resolve) => (ask = resolve));
    const own = writer.records.inOneWrite.bind(writer.records);
    writer.records.inOneWrite = (work, signal) => {
      ask();
      return own(work, signal);
    };
    const done = outsideTheClear(() => writes[next]!(writer));
    done.catch(() => undefined);
    started.push(done);
    await (holding > 0 ? Promise.race([asked, done]) : done);
  };

  const reads = clearing.records as unknown as Record<"get" | "list" | "select", (...given: unknown[]) => Promise<unknown>>;
  for (const method of ["get", "list", "select"] as const) {
    const read = reads[method].bind(reads);
    reads[method] = async (...given) => {
      const result = await read(...given);
      if ([result].flat().some((record) => (record as { id?: string } | null)?.id === id)) await startNext();
      return result;
    };
  }

  await clear(clearing);
  await Promise.all(started);
  assert.ok(started.length > 0, "the other write was started once the first had read the record");
  return started.length;
}
