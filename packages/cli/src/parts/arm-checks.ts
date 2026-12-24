import { composeParts } from "@storytree/plugin-loader";

import type { ArmCheck } from "../door/mount.js";

export default await composeParts<ArmCheck>(import.meta.url, "armChecks");
