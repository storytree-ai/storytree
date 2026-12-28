import { readFile, stat } from "node:fs/promises";

const SHOWN = 200;

const parsed = (line) => {
  if (!line.startsWith("{")) return undefined;
  try { return JSON.parse(line); }
  catch { return undefined; }
};

function commandOf(lines, last, lastAt) {
  const id = last.parent_tool_use_id;
  let call;
  for (let k = lines.length - 1; k >= 0 && !call; k -= 1) {
    if (lines[k].includes(`"id":"${id}"`)) call = parsed(lines[k])?.message?.content?.find?.((one) => one.type === "tool_use" && one.id === id);
  }
  const said = [call?.name ?? last.tool_name, call?.input?.command ?? call?.input?.description].filter(Boolean).join(": ").replace(/\s+/g, " ").trim();
  return { text: said.length > SHOWN ? `${said.slice(0, SHOWN)}...` : said, began: lastAt - last.elapsed_time_seconds * 1000, session: last.session_id };
}

export async function readGrowth(path) {
  const modified = await stat(path).then((found) => found.mtimeMs, () => undefined);
  if (modified === undefined) return undefined;
  const text = await readFile(path, "utf8").catch(() => "");
  if (!text.includes('"heartbeat":true')) return { grew: modified, modified };
  const lines = text.split("\n");
  let real, first, last;
  for (let k = lines.length - 1; k >= 0 && !real; k -= 1) {
    const event = parsed(lines[k]);
    if (!event) continue;
    if (event.type !== "tool_progress" || event.heartbeat !== true) real = event;
    else { first = event; last ??= event; }
  }
  if (!last) return { grew: modified, modified };
  const beatAt = (beat) => Date.parse(beat.written_at) || modified - (last.elapsed_time_seconds - beat.elapsed_time_seconds) * 1000;
  return { grew: Date.parse(real?.written_at ?? real?.timestamp) || beatAt(first), modified, command: commandOf(lines, last, beatAt(last)) };
}
