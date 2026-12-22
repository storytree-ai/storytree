import { composeParts } from "@storytree/plugin-loader";

import type { PipelineJob } from "@storytree/app-setup/pipeline";

export default await composeParts<PipelineJob>(import.meta.url, "pipelineJobs");
