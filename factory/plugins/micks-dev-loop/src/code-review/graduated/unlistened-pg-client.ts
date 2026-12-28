import { argsOf, DEFINED, escapeRegExp, loopEnd, mask, type Span } from "./scan.js";

export function unlistenedPgClients(text: string): number[] {
  const code = mask(text);
  const lineAt = (at: number) => text.slice(0, at).split("\n").length;
  const pg = pgBindings(text, code);
  if (pg === null) return [];
  const bodies = functionBodies(code);
  const lines: number[] = [];
  const made = [...[...pg.modules].map((name) => `${escapeRegExp(name)}\\s*\\.\\s*Client`), ...[...pg.clients].map(escapeRegExp)];
  const constructed = made.length === 0 ? "" : `new\\s+(?:${made.join("|")})\\s*\\(|`;
  for (const kept of code.matchAll(new RegExp(`(?<![\\w$.])(?:const|let|var)\\s+([\\w$]+)\\s*(?::[^=;\\n]+)?=\\s*(?:${constructed}await\\s+[\\w$.]+\\.\\s*connect\\s*\\(\\s*\\))`, "g"))) {
    const [from, to] = bodies.filter(([start, end]) => start < kept.index && kept.index < end).sort((a, b) => b[0] - a[0])[0] ?? [0, code.length];
    const listens = [...code.slice(from, to).matchAll(new RegExp(`(?<![\\w$.])${escapeRegExp(kept[1]!)}\\s*\\.\\s*(?:on|once)\\s*\\(`, "g"))].some((call) => {
      const args = argsOf(code, from + call.index + call[0].length - 1);
      return args?.args[0] !== undefined && /^(["'`])error\1$/.test(text.slice(...args.args[0]).trim());
    });
    if (!listens) lines.push(kept.index);
  }
  const holders = new Set<string>();
  for (const head of code.matchAll(DEFINED)) {
    const from = head.index + head[0].length;
    const to = loopEnd(code, from);
    if (lines.some((at) => from < at && at < to)) holders.add(head[1] ?? head[2]!);
  }
  for (const head of code.matchAll(/(?<![\w$.])([\w$]+)\s*\(/g)) {
    if (!holders.has(head[1]!)) continue;
    const call = argsOf(code, head.index + head[0].length - 1);
    if (call?.args.some(([from, to]) => /^\s*(?:async\b\s*)?(?:function\b|\([^)]*\)\s*=>|[\w$]+\s*=>)/.test(code.slice(from, to)))) lines.push(head.index);
  }
  return [...new Set(lines.map(lineAt))].sort((a, b) => a - b);
}

function pgBindings(text: string, code: string): { modules: Set<string>; clients: Set<string> } | null {
  const modules = new Set<string>();
  const clients = new Set<string>();
  let imports = false;
  for (const head of text.matchAll(/(?<![\w$.])import\s([^;]*?)from\s*(["'])pg\2/g)) {
    if (!code.startsWith("import", head.index)) continue;
    imports = true;
    const clause = head[1]!.trim();
    const whole = /^\s*([\w$]+)/.exec(clause) ?? /\*\s*as\s+([\w$]+)/.exec(clause);
    if (whole !== null) modules.add(whole[1]!);
    for (const part of /^[^{]*\{([^}]*)\}/.exec(clause)?.[1]?.split(",") ?? []) {
      const named = /^\s*Client(?:\s+as\s+([\w$]+))?\s*$/.exec(part);
      if (named !== null) clients.add(named[1] ?? "Client");
    }
  }
  if (!imports) return null;
  for (const head of code.matchAll(/(?<![\w$.])(?:const|let|var)\s*\{([^}]*)\}\s*=\s*([\w$]+)\b/g)) {
    if (!modules.has(head[2]!)) continue;
    for (const part of head[1]!.split(",")) {
      const named = /^\s*Client(?:\s*:\s*([\w$]+))?\s*$/.exec(part);
      if (named !== null) clients.add(named[1] ?? "Client");
    }
  }
  return { modules, clients };
}

function functionBodies(code: string): Span[] {
  const bodies: Span[] = [];
  const methodStarts = new Set([...code.matchAll(/(?:^|[{};,])\s*(?:(?:static|async|get|set)\s+)*(?:\*\s*)?(?=[\w$])/g)].map((prefix) => prefix.index + prefix[0].length));
  for (const head of code.matchAll(/(?<![\w$.])function\b|=>\s*\{|(?<![\w$])([\w$]+)\s*\(/g)) {
    let open = head.index + head[0].length - 1;
    if (head[1] !== undefined) {
      if (!methodStarts.has(head.index)) continue;
      if (/^(?:if|for|while|switch|catch|with)$/.test(head[1])) continue;
      const params = argsOf(code, open);
      const brace = params === null ? null : /^\s*(?::[^;{}]*)?\{/.exec(code.slice(params.end));
      if (params === null || brace === null) continue;
      open = params.end + brace[0].length - 1;
    } else if (head[0] === "function") {
      const params = argsOf(code, code.indexOf("(", head.index));
      if (params === null) continue;
      open = code.indexOf("{", params.end);
    }
    const body = open === -1 ? null : argsOf(code, open);
    if (body !== null) bodies.push([open, body.end]);
  }
  return bodies;
}
