import { composeParts } from "@storytree/plugin-loader";

import type { ProjectRecords } from "../door/mount.js";

export default await composeParts<ProjectRecords>(import.meta.url, "projectRecords");
