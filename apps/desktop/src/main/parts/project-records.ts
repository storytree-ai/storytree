import type { Storytree } from "@storytree/library";
import { composeParts } from "@storytree/plugin-loader";

interface ProjectRecordsPart {
  readonly name: string;
  forget(server: Storytree, project: string): Promise<void>;
}

export default await composeParts<ProjectRecordsPart>(import.meta.url, "projectRecords");
