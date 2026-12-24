import type { SurfaceDeclaration } from "../door/mount.js";
import { composeParts } from "@storytree/plugin-loader";

export default await composeParts<SurfaceDeclaration>(import.meta.url, "surfaces");
