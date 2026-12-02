import { composeParts } from "@storytree/plugin-loader";

export default await composeParts<string>(import.meta.url, "guidance");
