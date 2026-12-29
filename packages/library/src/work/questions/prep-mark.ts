import type { SchemaRecord } from "../../records/index.js";

export const prepCurrent = ({ fields: { prep } }: SchemaRecord<"question">): boolean => prep !== undefined && prep.editedAt === undefined;
