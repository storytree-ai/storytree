// Capability 6 · Tool server (the MCP server)
import type { StoryRecordKind } from "@storytree/library";
import { composeParts } from "@storytree/plugin-loader";

export default await composeParts<StoryRecordKind>(import.meta.url, "storyKinds");
