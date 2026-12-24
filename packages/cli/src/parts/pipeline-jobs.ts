import { composeParts } from "@storytree/plugin-loader";

import type { PipelineJob } from "../door/mount.js";

export default await composeParts<PipelineJob>(import.meta.url, "pipelineJobs");
