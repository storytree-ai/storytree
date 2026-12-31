export async function exportLibrary(library) {
  const tree = await library.projectTree();
  const notes = await library.search("");

  const where = new Map();
  for (const story of tree.stories) {
    const file = `stories/${storyName(story.title)}.md`;
    where.set(story.id, { file });
    for (const capability of story.capabilities) where.set(capability.id, { file, number: numberOf(capability.title) });
  }

  const prose = new Map();
  for (const kind of ["story", "capability"]) for (const record of await library.list(kind)) if (record.fields.text !== undefined) prose.set(record.id, record.fields.text);

  const files = new Map();
  for (const story of tree.stories) {
    files.set(where.get(story.id).file, await printStory(library, story, prose));
  }
  for (const note of notes) {
    if (note.type !== "decision" || foundingBookOf(note.fields.text) !== undefined) continue;
    const record = recordOf(note.fields.text);
    const name = record === undefined ? storyName(note.fields.title) : record.toLowerCase();
    files.set(`decisions/${name}.md`, printDecision(note, [].concat(note.fields.frontCoverOf).map((id) => where.get(id)).filter(Boolean)));
  }
  return files;
}

async function printStory(library, story, prose) {
  const text = prose.get(story.id) ?? "";
  const heading = /(?:^|\n\n)## /.exec(text);
  const opening = heading === null ? text : text.slice(0, heading.index);
  const closing = heading === null ? "" : text.slice(heading.index).replace(/^\n\n/, "");
  const out = [`# Story: ${story.title.charAt(0).toLowerCase()}${story.title.slice(1)}`];
  if (story.description !== undefined) out.push(`**What it is.** ${story.description}`);
  if (opening !== "") out.push(opening);
  out.push("---");

  const numbers = new Map(story.capabilities.map((capability) => [capability.id, numberOf(capability.title)]));
  for (const capability of story.capabilities) {
    out.push(`## ${capability.title}`);
    if (capability.description !== undefined) out.push(capability.description);
    let own = prose.get(capability.id) ?? "";
    const dependsLine = /^- \*\*Depends on:\*\*.*(?:\n[ \t]+(?!- )\S.*)*/.exec(own)?.[0];
    if (dependsLine !== undefined) own = own.slice(dependsLine.length);
    const contractsLine = /(?:^|\n\n)(\*\*Contracts\*\*[^\n]*)$/.exec(own);
    if (contractsLine !== null) own = own.slice(0, contractsLine.index);
    const on = capability.dependsOn.map((id) => numbers.get(id));
    const list = [dependsLine ?? `- **Depends on:** ${on.length === 0 ? "nothing in this story" : listed(on)}.`];
    const covers = await library.frontCovers(capability.id);
    if (covers.length > 0) {
      list.push("- **Its shelf,** founding book first:");
      for (const cover of covers) list.push(`  - ${shelfItem(cover)}`);
    }
    const rest = own.replace(/^\n\n/, "").replace(/^\n/, "");
    const continues = rest !== "" && (dependsLine === undefined ? /^\s*- /.test(rest) : !own.startsWith("\n\n"));
    if (continues) list.push(rest);
    out.push(list.join("\n"));
    if (rest !== "" && !continues) out.push(rest);
    if (capability.contracts.length > 0) {
      out.push([contractsLine?.[1] ?? "**Contracts:**", ...capability.contracts.map((contract) => `${numberOf(contract.title).split(".")[1]}. ${contract.title.replace(/^[\d.]+ · /, "")}`)].join("\n"));
    }
  }
  if (closing !== "") out.push("---", closing);
  return `${out.join("\n\n")}\n`;
}

function shelfItem(cover) {
  const book = foundingBookOf(cover.fields.text);
  if (book !== undefined) {
    const label = /: founding book(?: \((.*)\))?$/.exec(cover.fields.title)?.[1];
    return `**Founding book${label === undefined ? "" : ` (${label})`}:** ${book}`;
  }
  const record = recordOf(cover.fields.text);
  return `${cover.fields.title}${record === undefined ? "" : ` (${record}, decisions/${record.toLowerCase()}.md)`}.`;
}

function printDecision(note, nodes) {
  const paragraphs = note.fields.text.split("\n\n");
  const full = /^Full record: (.*?)\.?$/.exec(paragraphs.at(-1) ?? "")?.[1];
  if (full !== undefined) paragraphs.pop();
  const cover = nodes.map((node) => (node.number === undefined ? node.file : `${node.file}, capability ${node.number}`)).join("; ") || "none";
  const fields = [`- **Front cover of:** ${cover}`, ...(full === undefined ? [] : [`- **Full record:** ${full}`])];
  return `${[`# ${note.fields.title}`, fields.join("\n"), ...paragraphs].join("\n\n")}\n`;
}

function foundingBookOf(text) {
  const match = /^([\s\S]*)\n\nFounding book of stories\/\S+\.md, capability \d+\.$/.exec(text);
  return match?.[1];
}

function recordOf(text) {
  return /^Full record: (ADR-\d+)\b/m.exec(text)?.[1];
}

function storyName(title) {
  return title.replace(/^the\s+/i, "").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function numberOf(title) {
  return /^(\d+(?:\.\d+)?) · /.exec(title)?.[1] ?? "";
}

function listed(items) {
  return items.length === 1 ? items[0] : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}
