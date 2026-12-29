export declare function diffTests(root: string, diff: string): { tests: { file: string; line: number }[]; kept: { file: string; line: number }[] };
export declare function helperTests(text: string, readImport: (specifier: string) => string | undefined): { line: number; test: string; parts: string[]; from: number; to: number; own: number | undefined; bare: boolean; body: string }[];
export declare function heldBefore(root: string, blob: string, file: string): (imported: string) => string | undefined;
