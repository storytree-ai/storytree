export interface Element {
  readonly tag: string;
  readonly attributes: Record<string, string>;
  readonly children: Element[];
  text: string;
}

export interface Testcase {
  readonly name: string;
  readonly file: string;
  readonly suites: string[];
  readonly status: "passed" | "failed" | "skipped";
  readonly message?: string;
  readonly body: string;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/;

function decode(text: string): string {
  return text.replace(/&(?:(lt|gt|amp|quot|apos)|#(\d+)|#x([0-9a-fA-F]+));|&/g, (whole, name: string | undefined, decimal: string | undefined, hex: string | undefined) => {
    if (name !== undefined) return ENTITIES[name]!;
    if (decimal !== undefined) return String.fromCodePoint(Number(decimal));
    if (hex !== undefined) return String.fromCodePoint(Number.parseInt(hex, 16));
    throw new Error(`not well-formed XML: a bare & in ${JSON.stringify(text.slice(0, 200))}`);
  });
}

export function parseXml(xml: string): Element {
  const forbidden = NOT_XML.exec(xml);
  if (forbidden) throw new Error(`not well-formed XML: character code ${forbidden[0].charCodeAt(0)} at ${forbidden.index}`);
  const token = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z][\w.:-]*)\s*>|<([A-Za-z][\w.:-]*)((?:\s+[\w.:-]+\s*=\s*"[^"<]*")*)\s*(\/?)>|([^<]+)/y;
  const document: Element = { tag: "", attributes: {}, children: [], text: "" };
  const open = [document];
  while (token.lastIndex < xml.length) {
    const at = token.lastIndex;
    const match = token.exec(xml);
    if (!match) throw new Error(`not well-formed XML at ${at}: ${JSON.stringify(xml.slice(at, at + 120))}`);
    const [, cdata, closing, opening, attributeText, selfClosing, text] = match;
    const inside = open.at(-1)!;
    if (cdata !== undefined) inside.text += cdata;
    else if (text !== undefined) inside.text += decode(text);
    else if (closing !== undefined) {
      if (closing !== inside.tag) throw new Error(`not well-formed XML: </${closing}> closes <${inside.tag}>`);
      open.pop();
    } else if (opening !== undefined) {
      const attributes: Record<string, string> = {};
      for (const [, name, value] of (attributeText ?? "").matchAll(/\s([\w.:-]+)\s*=\s*"([^"]*)"/g)) attributes[name!] = decode(value!);
      const element: Element = { tag: opening, attributes, children: [], text: "" };
      inside.children.push(element);
      if (!selfClosing) open.push(element);
    }
  }
  if (open.length !== 1) throw new Error(`not well-formed XML: <${open.at(-1)!.tag}> is never closed`);
  return document;
}

export function testcases(element: Element, suites: string[] = []): Testcase[] {
  return element.children.flatMap(child => {
    if (child.tag === "testsuite") return testcases(child, [...suites, child.attributes.name ?? ""]);
    if (child.tag !== "testcase") return testcases(child, suites);
    const failure = child.children.find(({ tag }) => tag === "failure" || tag === "error");
    const skipped = child.children.find(({ tag }) => tag === "skipped");
    const message = (failure ?? skipped)?.attributes.message;
    return [{
      name: child.attributes.name ?? "",
      file: child.attributes.file ?? "",
      suites,
      status: failure ? "failed" : skipped ? "skipped" : "passed",
      ...(message === undefined ? {} : { message }),
      body: failure?.text ?? "",
    } satisfies Testcase];
  });
}
