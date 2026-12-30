const KEYWORD = /^(then|do|else|elif|if|while|until|!|\{|time|function|coproc)$/;
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
const LOOKUP = /^-[A-Za-z]*[vV]/;
const NOT_PROGRAMS = new Set(["command", "builtin"]);

const WRAPPERS = new Map<string, readonly [short: string, long: readonly string[], positional?: number]>([
  ["env", ["uCS", ["unset", "chdir", "split-string"]]],
  ["command", ["", []]],
  ["builtin", ["", []]],
  ["exec", ["a", []]],
  ["nohup", ["", []]],
  ["timeout", ["ks", ["kill-after", "signal"], 1]],
  ["sudo", ["ugpCDRThrtU", ["user", "group", "prompt", "close-from", "chdir", "chroot", "command-timeout", "host", "role", "type", "other-user"]]],
  ["nice", ["n", ["adjustment"]]],
  ["xargs", ["adEILnPs", ["arg-file", "delimiter", "max-args", "max-procs", "max-chars", "process-slot-var"]]],
  ["stdbuf", ["ioe", ["input", "output", "error"]]],
  ["setsid", ["", []]],
  ["ionice", ["cnpPu", ["class", "classdata", "pid", "pgid", "uid"]]],
]);

export function commandWords(text: string): string[] {
  return text.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? [];
}

export function commandAt(words: readonly string[]): { at: number; wrappers: string[]; external: boolean } {
  const wrappers: string[] = [];
  const found = (at: number) => ({ at: Math.min(at, words.length), wrappers, external: wrappers.some((name) => !NOT_PROGRAMS.has(name)) });
  let at = 0;
  while (at < words.length) {
    const word = words[at]!;
    if (KEYWORD.test(word)) {
      at += word === "function" || (word === "time" && words[at + 1] === "-p") ? 2 : 1;
      continue;
    }
    if (ASSIGNMENT.test(word)) {
      at += 1;
      continue;
    }
    const name = word.split(/[\\/]/).at(-1)!;
    const wrapper = WRAPPERS.get(name);
    if (wrapper === undefined) break;
    wrappers.push(name);
    const [short, long, positional = 0] = wrapper;
    for (at += 1; words[at]?.startsWith("-"); at += 1) {
      const option = words[at]!;
      if (option === "--") {
        at += 1;
        break;
      }
      if (name === "command" && LOOKUP.test(option)) return found(words.length);
      if (option.startsWith("--") ? long.includes(option.slice(2)) : [...option].findIndex((letter) => short.includes(letter)) === option.length - 1) at += 1;
    }
    at += positional;
  }
  return found(at);
}
