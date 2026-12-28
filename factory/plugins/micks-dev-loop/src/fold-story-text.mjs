import { pathToFileURL } from "node:url";

import { reach } from "./reach.mjs";

const PREFIX = "Story text: ";
const COMMAND = "fold-story-text";

export async function foldStoryText(library, { dryRun = false } = {}) {
  const notes = await library.search("");
  const coverOf = new Map();
  for (const note of notes) {
    const shelf = note.type === "decision" ? [].concat(note.fields.frontCoverOf ?? [])[0] : undefined;
    if (shelf !== undefined) coverOf.set(note.id, shelf);
  }
  const written = new Map();
  for (const entry of await library.history({ types: ["definition"] })) if (entry.action === "created") written.set(entry.recordId, entry.seq);
  const pieces = notes.filter((note) => note.type === "definition" && note.fields.term.startsWith(PREFIX));
  pieces.sort((a, b) => (written.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (written.get(b.id) ?? Number.MAX_SAFE_INTEGER));

  const behind = new Map();
  const uncovered = [];
  for (const piece of pieces) {
    const cover = piece.fields.links?.find((id) => coverOf.has(id));
    if (cover === undefined) uncovered.push(piece.id);
    else behind.set(coverOf.get(cover), [...(behind.get(coverOf.get(cover)) ?? []), piece]);
  }

  const nodes = [];
  const orphaned = [];
  let retired = 0;
  for (const [id, own] of behind) {
    const node = await library.get(id);
    if (node === null || (node.type !== "story" && node.type !== "capability")) {
      orphaned.push(...own.map((piece) => piece.id));
      if (dryRun) continue;
      for (const piece of own) {
        await library.retire(piece.id, `The story or capability its cover names, ${id}, is retired; its prose goes with it (ADR-1050 D1).`);
        retired += 1;
      }
      continue;
    }
    const texts = own.map((piece) => piece.fields.meaning);
    const folded = node.type === "story" ? storyText(texts) : capabilityText(texts);
    const text = node.fields.text === undefined ? folded : `${node.fields.text}\n\n${folded}`;
    nodes.push({ id, pieces: own.length });
    if (dryRun) continue;
    if (node.type === "story") await library.editStory(id, { text });
    else await library.editCapability(id, { text });
    for (const piece of own) {
      await library.retire(piece.id, `Folded into the text of ${id} (ADR-1050 D1).`);
      retired += 1;
    }
  }
  return { nodes, retired, uncovered, orphaned };
}

function storyText(texts) {
  const closing = texts.filter((text) => text.startsWith("## "));
  return [...texts.filter((text) => !text.startsWith("## ")), ...closing].join("\n\n");
}

function capabilityText(texts) {
  const depends = texts.find((text) => text.startsWith("- **Depends on:**"));
  const contracts = texts.find((text) => text.startsWith("**Contracts**"));
  const ordered = [depends, ...texts.filter((text) => text !== depends && text !== contracts), contracts].filter((text) => text !== undefined);
  return ordered.reduce((all, text, index) => (index === 0 ? text : `${all}${isListItem(ordered[index - 1]) && isListItem(text) ? "\n" : "\n\n"}${text}`), "");
}

function isListItem(text) {
  return /^\s*- /.test(text);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(`\n${COMMAND}: ${error.stack ?? error.message}`);
      process.exitCode = 1;
    },
  );
}

async function main(args) {
  const dryRun = args.includes("--dry-run");
  const project = args.includes("--project") ? args[args.indexOf("--project") + 1] : "storytree";
  const root = process.cwd();
  const { connect } = await reach(root, "@storytree/library");
  const { readLibrary, storytreeHome } = await reach(root, "@storytree/project-and-caller", ["@storytree/repo-checks/library-server"]);
  const { settingLibraryServer } = await reach(root, "@storytree/repo-checks/library-server");
  const server = await settingLibraryServer(COMMAND, { setting: readLibrary(storytreeHome()), writes: !dryRun });
  try {
    const storytree = await connect(server.where);
    try {
      const library = await storytree.openProject(project, { create: false });
      try {
        const { nodes, retired, uncovered, orphaned } = await foldStoryText(library, { dryRun });
        console.log(`${dryRun ? "would fold" : "folded"} ${nodes.reduce((sum, node) => sum + node.pieces, 0)} pieces into ${nodes.length} stories and capabilities of ${project}; retired ${retired}`);
        console.log(uncovered.length === 0 ? "every piece had a cover" : `left, behind no cover: ${uncovered.join(", ")}`);
        if (orphaned.length > 0) console.log(`${dryRun ? "would retire" : "retired"}, behind a retired node's cover: ${orphaned.join(", ")}`);
      } finally {
        await library.close();
      }
    } finally {
      await storytree.close();
    }
  } finally {
    await server.stop();
  }
  return 0;
}
