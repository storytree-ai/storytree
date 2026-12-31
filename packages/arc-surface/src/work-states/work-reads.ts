import type { Library } from "@storytree/library";
import { workRecords } from "@storytree/work-records";

type Door = ReturnType<typeof workRecords<Library>>;

export type Holds = Awaited<ReturnType<Door["holds"]>>;
export type Hold = Holds["waits"][string][number];
export type NoteWait = NonNullable<Holds["waitsFor"]>[string][number];
export type Releaser = NoteWait["releaser"];
export type BoardArcView = Awaited<ReturnType<Door["boardArcs"]>>[number];
export type BoardIncrement = BoardArcView["increments"][number];
export type ArcLifecycle = BoardArcView["state"];
export type ArcView = Awaited<ReturnType<Door["arcViews"]>>[number];
export type ArcMessage = Awaited<ReturnType<Door["arcMessages"]>>[number];
export type DayWindow = Parameters<Door["closedArcs"]>[0];
export type NewIncrement = Parameters<Door["addIncrement"]>[0];
export type Question = Awaited<ReturnType<Door["listQuestions"]>>[number];
export type Increment = Awaited<ReturnType<Door["listIncrements"]>>[number];
