function selection(query) {
  const words = query.replace(/\([^()]*\)/g, "").match(/\.\.\.\s*on\s+\w+|\w+|[{}]/g);
  let next = words.indexOf("{");
  const fields = () => {
    const found = [];
    for (next++; words[next] !== "}";) {
      const name = words[next++];
      found.push(words[next] === "{" ? [name, fields()] : [name]);
    }
    next++;
    return found;
  };
  return fields();
}

function only(fields, value) {
  if (Array.isArray(value)) return value.map((one) => only(fields, one));
  if (!value || typeof value !== "object") return value;
  const kept = {};
  for (const [name, inner] of fields) {
    if (name.startsWith("...")) {
      if (!value.__typename || name.endsWith(` ${value.__typename}`)) Object.assign(kept, only(inner, value));
    } else if (name in value) kept[name] = inner ? only(inner, value[name]) : value[name];
  }
  return kept;
}

export const askedGh = (pullRequest) => async (args) => {
  if (args[1] === "graphql") {
    const query = args.find((one) => one.startsWith("query=")).slice("query=".length);
    return { stdout: JSON.stringify({ data: only(selection(query), { repository: { pullRequest } }) }) };
  }
  if (args[0] === "run" || args[1] === "--paginate") return { stdout: "" };
  const run = /\/actions\/runs\/(\d+)$/.exec(args[1]);
  if (run) return { stdout: JSON.stringify({ id: Number(run[1]), run_attempt: 3, status: "completed" }) };
  if (args[1].includes("/jobs?")) return { stdout: JSON.stringify({ jobs: [] }) };
  if (args[1].includes("/code-scanning/alerts?")) return { stdout: JSON.stringify([{}]) };
  throw new Error(`no route ${args.join(" ")}`);
};
