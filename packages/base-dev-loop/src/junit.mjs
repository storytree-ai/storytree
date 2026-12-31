export function parseJunit(xml) {
  const results = [];
  const suites = [];
  let open;
  const tags = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*"[^"]*")*)\s*(\/?)>/g;
  const fileExit = /cause: 'test failed',\s*exitCode: (\d+),\s*signal: null/;
  for (const match of xml.matchAll(tags)) {
    const [whole, closing, tag, attributeText, selfClosing] = match;
    const attributes = attributesOf(attributeText);
    if (tag === "testsuite") {
      if (closing) suites.pop();
      else if (!selfClosing) suites.push(attributes.name ?? "");
    } else if (tag === "testcase") {
      if (closing) {
        if (open !== undefined) results.push(open);
        open = undefined;
      } else {
        const result = { name: attributes.name ?? "", suites: [...suites], file: attributes.file ?? "", status: "passed" };
        if (selfClosing) results.push(result);
        else open = result;
      }
    } else if (!closing && open !== undefined && (tag === "failure" || tag === "error")) {
      open.status = "failed";
      if (attributes.message !== undefined) open.message = attributes.message;
      const bodyStart = match.index + whole.length;
      const bodyEnd = xml.indexOf("<", bodyStart);
      const exitCode = fileExit.exec(xml.slice(bodyStart, bodyEnd === -1 ? xml.length : bodyEnd))?.[1];
      if (exitCode !== undefined) open.exitCode = Number(exitCode);
    } else if (!closing && open !== undefined && tag === "skipped" && open.status !== "failed") {
      open.status = "skipped";
      if (attributes.message !== undefined) open.message = attributes.message;
    }
  }
  return results;
}

export function joinReports(reports) {
  const inside = reports.map((xml) => /<testsuites\b[^>]*>([\s\S]*)<\/testsuites>/.exec(xml)?.[1].trim()).filter(Boolean);
  return `<?xml version="1.0" encoding="utf-8"?>\n<testsuites>\n${inside.join("\n")}\n</testsuites>\n`;
}

function attributesOf(text) {
  const attributes = {};
  for (const [, name, value] of text.matchAll(/\s([\w:.-]+)\s*=\s*"([^"]*)"/g)) attributes[name] = decode(value);
  return attributes;
}

function decode(value) {
  const entities = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
  return value
    .replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_, entity) =>
      entity.startsWith("#x") ? String.fromCodePoint(Number.parseInt(entity.slice(2), 16))
      : entity.startsWith("#") ? String.fromCodePoint(Number(entity.slice(1)))
      : entities[entity],
    )
    .replaceAll("&quot;", '"');
}
