const TAIL = "; restore it, or reject this hit";

export const NUMBERED = /^(?:[a-z][a-z0-9-]*\s+)?\d+\.\d+(?![\d.])/;

export interface Quotes {
  readonly titles: readonly string[];
  readonly held: readonly string[];
}

export function weakeningIdentity(found: string): string {
  const head = found.replace(/^(test weakened \([^)]*\)) in the checkout [\s\S]*?: /, "$1: ");
  const at = head.indexOf(TAIL);
  const identity = at === -1 ? head : head.slice(0, at);
  return identity.replace(/^(test weakened \(amended\): contracts? .*? (?:is|are) (?:amended in|retired from) .*?, and the change weakens the tests under (?:it|them)): .*/, "$1");
}

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

export function sameWeakening(found: string, one: { readonly kind: string; readonly what: string; readonly quotes?: Quotes }): boolean {
  const earlier = weakeningIdentity(found);
  const now = weakeningIdentity(weakeningFound(one));
  if (earlier === now) return true;
  if (one.quotes === undefined) return false;
  const { titles, held } = one.quotes;
  if (titles.length === 0) return false;
  let rest = now;
  let head: string | undefined;
  for (const title of titles) {
    const at = rest.indexOf(`"${title}"`);
    if (at === -1) return false;
    head ??= rest.slice(0, at);
    rest = rest.slice(at + title.length + 2);
  }
  const match = new RegExp(`^${literal(head ?? "")}"([\\s\\S]*)"${literal(rest)}$`).exec(earlier);
  if (match === null) return false;
  const whole = [...titles, ...held].sort((a, b) => b.length - a.length).map(literal);
  const quoted = [...`${match[1]!}", "`.matchAll(new RegExp(`(${[...whole, "[\\s\\S]*?"].join("|")})", "`, "g"))].map((each) => each[1]!);
  const sameTitle = (was: string, title: string): boolean => {
    if (was === title) return true;
    const number = NUMBERED.exec(title)?.[0];
    if (number === undefined || NUMBERED.exec(was)?.[0] !== number || held.includes(was)) return false;
    const unquoted = held.filter((other) => NUMBERED.exec(other)?.[0] === number && !quoted.includes(other));
    return unquoted.length === 1 && unquoted[0] === title;
  };
  let at = 0;
  return titles.every((title) => {
    while (at < quoted.length) {
      const was = quoted[at++]!;
      if (sameTitle(was, title)) return true;
    }
    return false;
  });
}

export function weakeningHead(one: { readonly kind: string; readonly what: string }): string {
  return `test weakened (${one.kind}): ${one.what}`;
}

export function weakeningFound(one: { readonly kind: string; readonly what: string }, folder?: string): string {
  return `test weakened (${one.kind})${folder === undefined ? "" : ` in the checkout ${folder}`}: ${one.what}${TAIL} with the reason behind it, which the next review judges sceptically. A flaky-test fix that changes what a test checks is the owner's call, raised as a question (ADR-1352 D1), never cleared by the lane's own investigation; a rejection claiming no weakening counts only when this report confirms it (quality answer <hit> rejected --no-weakening)`;
}
