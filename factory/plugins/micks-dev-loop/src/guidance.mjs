export const REGION_START = "<!-- storytree:guidance START";
export const REGION_END = "<!-- storytree:guidance END -->";
export const BUDGETS = { "CLAUDE.md": 40_000, "AGENTS.md": 40_000, role: 36_000 };
export const ROOT_ROLE = "session-orchestrator";
export const ROLE_DIRS = { ".claude/agents": ".md", ".codex/agents": ".toml" };
export const SKILL_DIRS = [".claude/skills", ".agents/skills"];
export const SKILL_DESCRIPTION_MAX = 1024;

const REGENERATE = "Regenerate with `pnpm build:guidance`; `pnpm check:guidance` fails when this file has drifted from the library.";

export async function readRoles(library) {
  const notes = await library.search("");
  const titles = new Map(notes.map((note) => [note.id, note.fields.title ?? note.fields.term]));
  const roles = notes.filter((note) => note.type === "agent");
  const isRoot = (role) => nameOf(role) === ROOT_ROLE || (role.fields.aliases ?? []).includes(ROOT_ROLE);
  return {
    root: roles.find(isRoot),
    others: roles.filter((role) => !isRoot(role)).sort((a, b) => nameOf(a).localeCompare(nameOf(b))),
    skills: notes
      .filter((note) => note.type === "process" && note.fields.skill !== undefined)
      .sort((a, b) => a.fields.skill.localeCompare(b.fields.skill)),
    titles,
    notes: new Map(notes.map((note) => [note.id, note])),
  };
}

export function expectedFiles(roles, claudeMd) {
  const digest = roles.root === undefined ? noRoot() : digestOf(roles.root, roles.titles);
  const files = new Map([
    ["CLAUDE.md", withRegion(claudeMd, digest)],
    ["AGENTS.md", `<!-- GENERATED from the library's agent roles; do not edit by hand. ${REGENERATE} -->\n\n# storytree 0.3: agent guidance\n\n${digest}\n`],
  ]);
  for (const role of roles.others) {
    const name = nameOf(role);
    const marker = `<!-- GENERATED from the library's "${role.fields.title}" agent role; do not edit by hand. ${REGENERATE} -->`;
    const prompt = promptOf(role, roles.titles);
    const model = role.fields.model === undefined ? "" : `model: ${role.fields.model}\n`;
    const effort = role.fields.effort === undefined ? "" : `effort: ${role.fields.effort}\n`;
    const tools = role.fields.allowedTools === undefined ? "" : `tools: ${role.fields.allowedTools.join(", ")}\n`;
    const skills = role.fields.skills === undefined ? "" : `skills: ${role.fields.skills.join(", ")}\n`;
    const omit = role.fields.omitClaudeMd === true ? "omitClaudeMd: true\n" : "";
    files.set(`.claude/agents/${name}.md`, `---\nname: ${name}\ndescription: ${JSON.stringify(role.fields.oneLine)}\n${model}${effort}${tools}${skills}${omit}---\n\n${marker}\n\n${prompt}\n`);
    files.set(
      `.codex/agents/${name}.toml`,
      `name = ${JSON.stringify(name)}\ndescription = ${JSON.stringify(role.fields.oneLine)}\n` +
        `model_reasoning_effort = "${role.fields.effort ?? (role.fields.model === "opus" ? "high" : "medium")}"\n` +
        `developer_instructions = """\n${tomlMultiline(`${marker}\n\n${prompt}`)}\n"""\n`,
    );
  }
  for (const skill of roles.skills ?? []) {
    const { description, skill: name, title } = skill.fields;
    if (description.length > SKILL_DESCRIPTION_MAX) {
      throw new Error(`the skill "${name}" (${title}) has a description of ${description.length.toLocaleString("en")} characters; Codex loads none over ${SKILL_DESCRIPTION_MAX.toLocaleString("en")}`);
    }
    const marker = `<!-- GENERATED from the library's "${title}" process; do not edit by hand. ${REGENERATE} -->`;
    const text = `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${marker}\n\n${skillOf(skill, roles.titles, roles.notes ?? new Map())}\n`;
    for (const dir of SKILL_DIRS) files.set(`${dir}/${name}/SKILL.md`, text);
  }
  return files;
}

export function driftOf(expected, disk) {
  const drift = [];
  for (const [file, content] of expected) {
    const actual = disk.read(file);
    if (actual === undefined) drift.push({ file, problem: "missing" });
    else if (lf(actual) !== lf(content)) drift.push({ file, problem: "stale" });
  }
  for (const [dir, extension] of Object.entries(ROLE_DIRS)) {
    for (const file of disk.list(dir)) {
      if (file.endsWith(extension) && !expected.has(file)) drift.push({ file, problem: "orphan" });
    }
  }
  for (const dir of SKILL_DIRS) {
    for (const file of disk.list(dir)) {
      if (file.endsWith("/SKILL.md") && !expected.has(file)) drift.push({ file, problem: "orphan" });
    }
  }
  return drift;
}

export function sourcesOf(roles) {
  const linked = (role) => [role.id, ...["context", "rules", "antiPatterns"].flatMap((key) => role.fields[key] ?? [])];
  const sources = new Map();
  if (roles.root !== undefined) for (const file of ["CLAUDE.md", "AGENTS.md"]) sources.set(file, linked(roles.root));
  for (const role of roles.others) {
    const name = nameOf(role);
    sources.set(`.claude/agents/${name}.md`, linked(role));
    sources.set(`.codex/agents/${name}.toml`, linked(role));
  }
  for (const skill of roles.skills ?? []) {
    const ids = [skill.id, ...(skill.fields.links ?? []), ...(skill.fields.branchEdges ?? []).map((edge) => edge.to)];
    for (const dir of SKILL_DIRS) sources.set(`${dir}/${skill.fields.skill}/SKILL.md`, ids);
  }
  return sources;
}

export function judgeDrift(drift, { sources, writes, me, since, branchChanged, onMain, wroteAt = new Map(), replaced = new Set(), predecessors = new Map(), landed = new Map(), roles, expected }) {
  const own = [];
  const others = [];
  for (const item of drift) {
    const ids = sources.get(item.file) ?? [];
    const entries = ids.flatMap((id) => {
      const history = [...(writes.get(id) ?? [])].sort((a, b) => a.seq - b.seq);
      return history
        .filter((entry, index) => item.problem === "orphan" || rendersChange(roles, expected, item.file, id, entry, history[index - 1]))
        .map((entry) => ({ id, actor: entry.actor ?? "writer not recorded", at: entry.at }));
    });
    const onBase = (entry) => landed.has(entry.actor) && entry.at <= landed.get(entry.actor);
    const left = entries.filter(onBase);
    const editor = entries.filter((entry) => !onBase(entry)).sort((a, b) => b.at.localeCompare(a.at))[0];
    const explained = left.length > 0 && (editor === undefined || (since !== undefined && editor.at < since));
    const changed = branchChanged?.has(item.file) === true;
    const after = changed ? wroteAt.get(item.file) : since;
    const floor = (actor) => (actor === me ? after : predecessors.has(actor) ? (changed ? after : predecessors.get(actor)) : null);
    const ownEntry = entries.find((entry) => floor(entry.actor) !== null && (floor(entry.actor) === undefined || entry.at >= floor(entry.actor)));
    let why;
    if (branchChanged === undefined) why = "git could not say what this branch changes";
    else if (replaced.has(item.file)) why = "it still holds text origin/main has replaced";
    else if (changed && after === undefined) why = "this branch changes it";
    else if (onMain.has(item.file)) why = "the library edit is already on origin/main: merge it";
    else if (ids.length === 0 || (editor === undefined && left.length === 0)) why = "no library note it is made from could be named";
    else if (ownEntry !== undefined) why = `${ownEntry.actor} edited a note it is made from`;
    else if (explained) why = `${left[0].actor}'s edit is on the branch's base`;
    else if (changed && !entries.some((entry) => entry.at > after)) why = "this branch changes it";
    if (why === undefined) others.push({ ...item, editor });
    else own.push({ ...item, why });
  }
  return { own, others };
}

function rendersChange(roles, expected, file, id, entry, previous) {
  if (roles === undefined || expected === undefined || entry.record?.fields === undefined || previous?.record?.fields === undefined) return true;
  try {
    const claudeMd = expected.get("CLAUDE.md") ?? `${REGION_START} -->\n${REGION_END}\n`;
    const before = expectedFiles(withFields(roles, id, previous.record.fields), claudeMd).get(file);
    const after = expectedFiles(withFields(roles, id, entry.record.fields), claudeMd).get(file);
    return before !== after;
  } catch {
    return true;
  }
}

export async function rolesChangedSince(library, since) {
  const changed = await library.history({ types: ["agent", "process"], from: since });
  const entries = [];
  for (const id of new Set(changed.map(({ recordId }) => recordId))) entries.push(...(await library.history({ id })));
  return entries;
}

export function orphanSources(drift, entries) {
  const made = new Map();
  for (const { recordId, type, record } of entries) {
    const files =
      type === "agent" && typeof record.fields.title === "string"
        ? Object.entries(ROLE_DIRS).map(([dir, extension]) => `${dir}/${nameOf(record)}${extension}`)
        : type === "process" && typeof record.fields.skill === "string"
          ? SKILL_DIRS.map((dir) => `${dir}/${record.fields.skill}/SKILL.md`)
          : [];
    for (const file of files) made.set(file, [...new Set([...(made.get(file) ?? []), recordId])]);
  }
  const sources = new Map();
  for (const { file, problem } of drift) if (problem === "orphan" && made.has(file)) sources.set(file, made.get(file));
  return sources;
}

export function ownView(roles, entries, { me, since, baseFiles, predecessors = new Map(), landed = new Map() }) {
  const mine = (entry) => (entry.actor === me ? entry.at >= since : predecessors.has(entry.actor) && entry.at >= predecessors.get(entry.actor));
  const kept = (entry) => entry.actor === me || mine(entry) || (landed.has(entry.actor) && entry.at <= landed.get(entry.actor));
  const histories = new Map();
  for (const entry of [...entries].sort((a, b) => a.seq - b.seq)) histories.set(entry.recordId, [...(histories.get(entry.recordId) ?? []), entry]);
  let view = roles;
  for (const note of [...(roles.root === undefined ? [] : [roles.root]), ...roles.others, ...(roles.skills ?? [])]) {
    const history = histories.get(note.id) ?? [];
    const first = history.findIndex(mine);
    if (first < 0) continue;
    const before = history.slice(0, first).reverse();
    const baseline = before.find((entry) => builtInto(roles, note.id, entry.record.fields, baseFiles)) ?? before.find((entry) => entry.at <= since);
    if (baseline === undefined) continue;
    const after = history.slice(history.indexOf(baseline) + 1);
    const others = [...new Set(after.filter((entry) => !kept(entry)).map((entry) => entry.actor ?? "writer not recorded"))];
    if (others.length === 0) continue;
    const refuse = () =>
      new Error(
        `the ${note.type === "process" ? "skill" : "role"} "${note.fields.title}" was also edited by ${others.join(", ")}, whose edit is not on origin/main ` +
          "and changed the same text as this session's: land after theirs merges, or redo your edit on top of it",
      );
    const running = { ...baseline.record.fields };
    for (const [index, entry] of after.entries()) {
      if (!kept(entry)) continue;
      const pred = (index === 0 ? baseline : after[index - 1]).record.fields;
      const next = entry.record.fields;
      for (const key of new Set([...Object.keys(pred), ...Object.keys(next)])) {
        if (same(pred[key], next[key])) continue;
        if (same(running[key], pred[key])) {
          if (next[key] === undefined) delete running[key];
          else running[key] = next[key];
        } else if (typeof running[key] === "string" && typeof pred[key] === "string" && typeof next[key] === "string") {
          const placed = mergeEdit(running[key], pred[key], next[key]);
          if (placed === undefined) throw refuse();
          running[key] = placed;
        } else if (Array.isArray(running[key]) && (Array.isArray(pred[key]) || pred[key] === undefined) && (Array.isArray(next[key]) || next[key] === undefined)) {
          const was = pred[key] ?? [];
          const now = next[key] ?? [];
          running[key] = [...running[key].filter((id) => !was.includes(id) || now.includes(id)), ...now.filter((id) => !was.includes(id) && !running[key].includes(id))];
        } else throw refuse();
      }
    }
    view = withFields(view, note.id, running);
  }
  return view;
}

function withFields(roles, id, fields) {
  const swap = (note) => (note.id === id ? { ...note, fields } : note);
  const titles = new Map(roles.titles);
  if (titles.has(id)) titles.set(id, fields.title ?? fields.term);
  const notes = roles.notes === undefined ? undefined : new Map(roles.notes);
  if (notes?.has(id)) notes.set(id, swap(notes.get(id)));
  return {
    ...roles,
    root: roles.root === undefined ? undefined : swap(roles.root),
    others: roles.others.map(swap),
    ...(roles.skills === undefined ? {} : { skills: roles.skills.map(swap).filter((note) => note.fields.skill !== undefined) }),
    titles,
    ...(notes === undefined ? {} : { notes }),
  };
}

function builtInto(roles, id, fields, baseFiles) {
  const swapped = withFields(roles, id, fields);
  let files;
  try {
    files = expectedFiles(swapped, baseFiles.get("CLAUDE.md") ?? `${REGION_START} -->\n${REGION_END}\n`);
  } catch {
    return false;
  }
  const made = [...sourcesOf(swapped)].filter(([file, ids]) => ids[0] === id && baseFiles.has(file)).map(([file]) => file);
  return made.length > 0 && made.every((file) => lf(files.get(file) ?? "") === lf(baseFiles.get(file)));
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function mergeEdit(running, pred, next) {
  const base = tokensOf(pred);
  const theirs = hunksOf(base, tokensOf(running));
  const mine = hunksOf(base, tokensOf(next));
  if (mine.some((m) => theirs.some((t) => m.start <= t.end && t.start <= m.end))) return undefined;
  let merged = "";
  let at = 0;
  for (const hunk of [...theirs, ...mine].sort((a, b) => a.start - b.start)) {
    merged += base.slice(at, hunk.start).join("") + hunk.text;
    at = hunk.end;
  }
  return merged + base.slice(at).join("");
}

const tokensOf = (text) => text.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];

function hunksOf(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const x = a.slice(p, a.length - s);
  const y = b.slice(p, b.length - s);
  const n = x.length;
  const m = y.length;
  const offset = n + m + 1;
  const v = new Int32Array(2 * offset + 1);
  const trace = [];
  const down = (row, k, d) => k === -d || (k !== d && row(k - 1) < row(k + 1));
  for (let d = 0, done = false; !done; d++) {
    for (let k = -d; k <= d; k += 2) {
      let i = down((key) => v[offset + key], k, d) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let j = i - k;
      while (i < n && j < m && x[i] === y[j]) {
        i++;
        j++;
      }
      v[offset + k] = i;
      if (i >= n && j >= m) done = true;
      if (done) break;
    }
    trace.push(v.slice(offset - d, offset + d + 1));
  }
  const edits = [];
  for (let d = trace.length - 1, i = n, j = m; d > 0; d--) {
    const row = (key) => trace[d - 1][key + d - 1];
    const k = i - j;
    const inserted = down(row, k, d);
    const prevI = row(inserted ? k + 1 : k - 1);
    const prevJ = prevI - (inserted ? k + 1 : k - 1);
    edits.push(inserted ? { at: prevI, text: y[prevJ] } : { at: prevI, deletes: true });
    i = prevI;
    j = prevJ;
  }
  const hunks = [];
  for (const edit of edits.reverse()) {
    let hunk = hunks.at(-1);
    if (hunk === undefined || hunk.end !== edit.at + p) hunks.push((hunk = { start: edit.at + p, end: edit.at + p, text: "" }));
    if (edit.deletes) hunk.end++;
    else hunk.text += edit.text;
  }
  return hunks;
}

export function overBudget(files) {
  const over = [];
  for (const [file, content] of files) {
    const budget = BUDGETS[file] ?? BUDGETS.role;
    const bytes = Buffer.byteLength(content, "utf8");
    if (bytes > budget) over.push({ file, bytes, budget });
  }
  return over;
}

export function nameOf(role) {
  return role.fields.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function digestOf(role, titles) {
  const { fields } = role;
  return [
    `**${fields.title}.** ${fields.oneLine}`,
    ...paragraphs(fields, ["role", "Role"], ["outcome", "Outcome"], ["workflow", "Workflow"], ["escalation", "Escalation"]),
    standsOn(role, titles),
  ].join("\n\n");
}

function promptOf(role, titles) {
  const { fields } = role;
  return [
    `# ${fields.title}`,
    fields.oneLine,
    ...paragraphs(fields, ["role", "Role"], ["outcome", "Outcome"], ["tools", "Tools"], ["workflow", "Workflow"], ["escalation", "Escalation"]),
    standsOn(role, titles),
  ].join("\n\n");
}

function skillOf(skill, titles, notes) {
  const { fields } = skill;
  const sections = [
    ["trigger", "When to use"],
    ["steps", "Steps"],
    ["surfaces", "Surfaces"],
    ["failureModes", "Failure modes"],
    ["verification", "Verification"],
  ].filter(([key]) => fields[key] !== undefined);
  const named = (id) => titleOf(id, skill, titles, "process");
  const links = [
    ...(fields.links ?? []).map((id) => `- ${named(id)}`),
    ...(fields.branchEdges ?? []).map((edge) => `- hands on to ${named(edge.to)}${edge.label === undefined ? "" : `: ${edge.label}`}`),
  ];
  return [
    `# ${fields.title}`,
    fields.statement,
    ...sections.map(([key, label]) => `## ${label}\n\n${key === "steps" ? withIncludes(skill, notes) : fields[key]}`),
    ...(links.length === 0 ? [] : [`## Stands on\n\nNotes in the library; find one by its title with the MCP server's \`search_notes\`.\n\n${links.join("\n")}`]),
  ].join("\n\n");
}

const INCLUDE = /^\{\{include ([a-z]+_[0-9a-f]{12})\}\}$/gm;

function withIncludes(skill, notes) {
  return skill.fields.steps.replace(INCLUDE, (_line, id) => {
    const note = notes.get(id);
    if (!(skill.fields.links ?? []).includes(id)) throw new Error(`the process "${skill.fields.title}" includes ${id}, which it does not link`);
    if (note?.type !== "pattern") throw new Error(`the process "${skill.fields.title}" includes ${id}, which is not a live pattern`);
    const { title, statement, approach, tradeoffs } = note.fields;
    return [`**${title}** (${id}, carried whole from the library; change it there).`, statement, approach, ...(tradeoffs === undefined ? [] : [tradeoffs])].join("\n\n");
  });
}

function paragraphs(fields, ...named) {
  return named.filter(([key]) => fields[key] !== undefined).map(([key, label]) => `**${label}.** ${fields[key]}`);
}

function standsOn(role, titles) {
  const groups = [
    ["context", "Required reading"],
    ["rules", "Rules"],
    ["antiPatterns", "Refuse"],
  ];
  const lines = groups
    .filter(([key]) => (role.fields[key] ?? []).length > 0)
    .map(([key, label]) => `- **${label}:** ${role.fields[key].map((id) => titleOf(id, role, titles)).join(" · ")}`);
  return ["**Stands on:** notes in the library; find one by its title with the MCP server's `search_notes`.", ...lines].join("\n");
}

function titleOf(id, note, titles, kind = "agent role") {
  const title = titles.get(id);
  if (title === undefined) throw new Error(`the ${kind} "${note.fields.title}" links to ${id}, which is not a live note`);
  return title;
}

function noRoot() {
  return (
    `The library holds no \`${ROOT_ROLE}\` agent role yet, so there is no guidance to generate here. ` +
    "What 0.3's own agents are told is the owner's call (ADR-0633 D1): it is written into the library as agent roles and principles, then generated into this file."
  );
}

function withRegion(claudeMd, digest) {
  const text = lf(claudeMd);
  const start = text.indexOf(REGION_START);
  const end = start < 0 ? -1 : text.indexOf(REGION_END, start);
  if (start < 0 || end < 0) {
    throw new Error(`CLAUDE.md has no generated region: it needs a line starting \`${REGION_START}\` and, after it, a line \`${REGION_END}\``);
  }
  const header = `${REGION_START}: generated from the library's \`${ROOT_ROLE}\` agent role; do not edit by hand. ${REGENERATE} -->`;
  return `${text.slice(0, start)}${header}\n\n${digest}\n\n${text.slice(end)}`;
}

function tomlMultiline(text) {
  return text.replace(/\\/g, "\\\\").replace(/"""/g, '""\\"');
}

function lf(text) {
  return text.replace(/\r\n/g, "\n");
}
