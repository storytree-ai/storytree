export interface Kept<T> {
  read(): T | undefined;
  write(value: T): void;
}

export type PageStorage = Pick<Storage, "getItem" | "setItem">;

function pageStorage(): PageStorage | null {
  try { return globalThis.localStorage ?? null; } catch { return null; }
}

export function pageKept<T>(key: string, accept: (value: unknown) => value is T, storage: PageStorage | null = pageStorage()): Kept<T> {
  return {
    read() {
      try {
        const value: unknown = JSON.parse(storage?.getItem(key) ?? "null");
        return accept(value) ? value : undefined;
      } catch { return undefined; }
    },
    write(value) {
      try { storage?.setItem(key, JSON.stringify(value)); } catch {}
    },
  };
}
