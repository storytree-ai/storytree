export const ONE_READ = 25_000;

const LINE = 1_900;

const CONTINUED = "⤷ ";

function broken(line: string): string {
  const pieces: string[] = [];
  let from = 0;
  let room = LINE;
  while (line.length - from > room) {
    const last = line.charCodeAt(from + room - 1);
    const to = from + room - (last >= 0xd800 && last <= 0xdbff ? 1 : 0);
    pieces.push(line.slice(from, to));
    from = to;
    room = LINE - CONTINUED.length;
  }
  return [...pieces, line.slice(from)].join(`\n${CONTINUED}`);
}

export function wrapped(text: string): string {
  return text.split("\n").map(broken).join("\n");
}

function ranges(lines: readonly string[]): string {
  const read: string[] = [];
  let from = 1;
  let length = LINE;
  for (let at = 1; at < lines.length; at += 1) {
    length += 1 + lines[at]!.length;
    if (length <= ONE_READ) continue;
    read.push(`${from}-${at}`);
    from = at + 1;
    length = lines[at]!.length;
  }
  return [...read, `${from}-${lines.length}`].join(", ");
}

export function readable(text: string, path: string, back?: string): string {
  const whole = wrapped(text);
  if (whole.length <= ONE_READ) return whole;
  const lines = whole.split("\n");
  const parts = ranges(lines);
  const note = (length: number) => ` This brief is ${length} characters in ${lines.length} lines, which one read does not show: read its saved copy ${path}, lines ${parts}, one range at a time with \`sed -n '<from>,<to>p' ${path}\`; a line starting ⤷ continues the one above.${back === undefined ? "" : ` Write your return to ${back}.`}`;
  let length = whole.length;
  while (length !== whole.length + note(length).length) length = whole.length + note(length).length;
  lines[0] += note(length);
  return lines.join("\n");
}
