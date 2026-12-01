// Capability 1 · Front door
import type { StoryRecordKind } from "@storytree/library";
import { composeParts } from "@storytree/plugin-loader";

export default await composeParts<StoryRecordKind>(import.meta.url, "storyKinds");
