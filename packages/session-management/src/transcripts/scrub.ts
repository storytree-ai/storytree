const SHAPES: readonly (readonly [RegExp, string])[] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[scrubbed: private key]"],
  [/\b(Bearer\s+)[A-Za-z0-9\-._~+/]{20,}=*/g, "$1[scrubbed: bearer token]"],
  [/\b(?:ya29\.[A-Za-z0-9_-]{20,}|gho_[A-Za-z0-9]{36,})/g, "[scrubbed: OAuth token]"],
  [/\b(?:sk-(?:ant-)?[A-Za-z0-9_-]{20,}|gh[psur]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{20,})/g, "[scrubbed: API key]"],
  [/\b([a-z][a-z0-9+.-]*:\/\/[^\s:/@"'\\]+:)[^\s@"'\\/]+(@)/gi, "$1[scrubbed: password]$2"],
];

const SECRET_NAME = /^(?:PGPASSWORD|CF_ACCESS_CLIENT_SECRET|.*_(?:TOKEN|SECRET|PASSWORD))$/;
const MIN_SECRET_LENGTH = 8;

function secretForms(): [string, string][] {
  const forms: [string, string][] = [];
  for (const [name, value] of Object.entries(process.env)) {
    if (value === undefined || value.length < MIN_SECRET_LENGTH || !SECRET_NAME.test(name)) continue;
    const marker = `[scrubbed: value of ${name}]`;
    forms.push([value, marker]);
    const escaped = JSON.stringify(value).slice(1, -1);
    if (escaped !== value) forms.push([escaped, marker]);
  }
  return forms.sort((a, b) => b[0].length - a[0].length);
}

export function scrub(text: string): string {
  const masked = secretForms().reduce((scrubbed, [value, marker]) => scrubbed.replaceAll(value, () => marker), text);
  return SHAPES.reduce((scrubbed, [shape, marker]) => scrubbed.replace(shape, marker), masked);
}
