// Capability 3 · Check records
import assert from "node:assert/strict";
import { test } from "node:test";

import { z } from "zod";

import { useStoryKinds, type FieldsOf, type RecordType, type SchemaRecord, type StoryRecordKind } from "@storytree/library";
import { withLibrary } from "@storytree/library/testing/pg";

const SHEET_SCHEMA = z.object({ words: z.string().min(1), heard: z.boolean() }).strict();

declare module "@storytree/library" {
  interface RecordSchemas {
    sheet: typeof SHEET_SCHEMA;
  }
}

const SHEET: StoryRecordKind = { kind: "sheet", version: 1, schema: SHEET_SCHEMA };

type Same<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;

const named: Same<Extract<RecordType, "sheet">, "sheet"> = true;
const typed: Same<FieldsOf<"sheet">, { words: string; heard: boolean }> = true;

test("3.25 · a story package that augments @storytree/library's RecordSchemas with its kind gets RecordType naming it and FieldsOf its schema's type, so its typed write and read need no cast and a write of the wrong type does not compile", async (t) => {
  assert.deepEqual([named, typed], [true, true]);
  t.after(useStoryKinds([SHEET]));
  await withLibrary(async (library) => {
    const written: SchemaRecord<"sheet"> = await library.createStoryRecord("sheet", { words: "park the globe idea", heard: false });
    const listed: SchemaRecord<"sheet">[] = await library.list("sheet");
    const words: string[] = listed.map((each) => each.fields.words);
    assert.deepEqual([written.fields, words], [{ words: "park the globe idea", heard: false }, ["park the globe idea"]]);
    // @ts-expect-error
    await assert.rejects(library.createStoryRecord("sheet", { words: 7, heard: false }), { name: "SchemaError" });
  });
});
