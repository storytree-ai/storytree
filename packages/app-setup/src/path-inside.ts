import path from "node:path";

export function isInside(candidate: string, folder: string, platform: NodeJS.Platform = process.platform): boolean {
  const kind = platform === "win32" ? path.win32 : path.posix;
  const fold = (file: string) => (platform === "win32" ? kind.resolve(file).toLowerCase() : kind.resolve(file));
  const relative = kind.relative(fold(folder), fold(candidate));
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${kind.sep}`) && !kind.isAbsolute(relative));
}

export function isStrictlyInside(candidate: string, folder: string, platform: NodeJS.Platform = process.platform): boolean {
  return isInside(candidate, folder, platform) && !isInside(folder, candidate, platform);
}
