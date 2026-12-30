import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export function loadedFiles(coverage: string, real: string, changed: Iterable<string>): Set<string> {
  const found = new Set<string>();
  const texts = [...changed].map((file) => [file, readFileSync(path.join(real, file), "utf8")] as const);
  for (const name of readdirSync(coverage).filter((one) => one.endsWith(".json"))) {
    try {
      const { result: scripts, "source-map-cache": cache } = JSON.parse(readFileSync(path.join(coverage, name), "utf8")) as { result?: { url?: string; functions?: { ranges: { endOffset: number }[] }[] }[]; "source-map-cache"?: Record<string, { data?: { sources?: string[]; sourcesContent?: (string | null)[] } }> };
      for (const { url, functions } of scripts ?? []) {
        const data = url === undefined ? undefined : (cache?.[url] ?? (url.startsWith("file:") ? cache?.[pathToFileURL(fileURLToPath(url)).href] : undefined))?.data;
        const copy = !data && url?.startsWith("file:") ? path.basename(fileURLToPath(url)) : undefined;
        for (const [file, text] of texts) if (data?.sourcesContent?.includes(text) || (copy === path.posix.basename(file) && functions?.[0]?.ranges[0]?.endOffset === text.length)) found.add(file);
        for (const at of [url, ...(data?.sources ?? [])]) {
          if (!at?.startsWith("file:")) continue;
          const relative = path.relative(real, fileURLToPath(at));
          if (!relative.startsWith("..") && !path.isAbsolute(relative)) found.add(relative.split(path.sep).join("/"));
        }
      }
    } catch {
      continue;
    }
  }
  return found;
}
