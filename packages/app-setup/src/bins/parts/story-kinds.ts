import type { StoryPart } from "@storytree/library";
import { composeParts } from "@storytree/plugin-loader";

export default await composeParts<StoryPart>(import.meta.url, "storyKinds");
