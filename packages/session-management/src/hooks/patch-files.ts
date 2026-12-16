const PATCH_FILE = /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/;

type PatchReplacement = { old_string: string; new_string: string };
type PatchEdit = { path: string; text?: string; replacements?: PatchReplacement[] };

export function patchEdits(patch: string): PatchEdit[] {
  const edits: PatchEdit[] = [];
  let adding: { path: string; text: string } | undefined;
  let updating: { path: string; replacements: PatchReplacement[] } | undefined;
  let hunk: { old: string[]; added: string[] } | undefined;
  const endHunk = () => {
    if (updating !== undefined && hunk !== undefined && (hunk.old.length > 0 || hunk.added.length > 0)) {
      updating.replacements.push({ old_string: hunk.old.join("\n"), new_string: hunk.added.join("\n") });
    }
    hunk = undefined;
  };
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("***")) {
      endHunk();
      adding = undefined;
      updating = undefined;
    } else if (line.startsWith("@@")) {
      endHunk();
      hunk = { old: [], added: [] };
    } else if (adding !== undefined && line.startsWith("+")) adding.text += `${line.slice(1)}\n`;
    else if (updating !== undefined) {
      hunk ??= { old: [], added: [] };
      const rest = line.slice(1);
      if (line.startsWith(" ")) {
        hunk.old.push(rest);
        hunk.added.push(rest);
      } else if (line.startsWith("-")) hunk.old.push(rest);
      else if (line.startsWith("+")) hunk.added.push(rest);
    }
    const file = PATCH_FILE.exec(line)?.[1]?.trimEnd();
    if (file === undefined || edits.some((edit) => edit.path === file)) continue;
    if (line.startsWith("*** Add File:")) edits.push((adding = { path: file, text: "" }));
    else if (line.startsWith("*** Update File:")) {
      updating = { path: file, replacements: [] };
      edits.push(updating);
    } else edits.push({ path: file });
  }
  endHunk();
  return edits;
}

export function patchFiles(patch: string): string[] {
  const files: string[] = [];
  for (const line of patch.split(/\r?\n/)) {
    const file = PATCH_FILE.exec(line)?.[1]?.trimEnd();
    if (file !== undefined && !files.includes(file)) files.push(file);
  }
  return files;
}
