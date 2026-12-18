import * as Schema from "effect/Schema";

import { ThreadId } from "./baseSchemas.ts";
import { SidebarSpaceView } from "./settings.ts";

/**
 * Split panes are client state: each app window keeps its own layout. An agent arranges them by
 * sending an intent through the server, which hands it to the window that reported last, the one
 * the user is most likely looking at. Windows report their layout so agents can read it.
 */
const PaneClientId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64));

export const PaneIntent = Schema.Union([
  Schema.TaggedStruct("open", {
    threadId: ThreadId,
    /** Beside the focused pane; without it the thread replaces the focused pane's tab. */
    split: Schema.optional(Schema.Literals(["right", "down"])),
  }),
  Schema.TaggedStruct("focus", { threadId: ThreadId }),
  Schema.TaggedStruct("close", { threadId: ThreadId }),
  Schema.TaggedStruct("zoom", { on: Schema.Boolean }),
  Schema.TaggedStruct("jumpToAttention", {}),
]);
export type PaneIntent = typeof PaneIntent.Type;

export const PaneIntentDelivery = Schema.Struct({ id: Schema.String, intent: PaneIntent });
export type PaneIntentDelivery = typeof PaneIntentDelivery.Type;

const PaneSnapshots = Schema.Array(
  Schema.Struct({
    /** This environment's threads in the pane's tabs; drafts and other machines' threads are left out. */
    threadIds: Schema.Array(ThreadId),
    activeThreadId: Schema.NullOr(ThreadId),
    focused: Schema.Boolean,
  }),
).check(Schema.isMaxLength(4));

export const PaneLayoutSnapshot = Schema.Struct({
  panes: PaneSnapshots,
  zoomed: Schema.Boolean,
  /**
   * The sidebar Space these panes belong to ("inbox" or a Space id). Each Space keeps its own
   * panes, like a cmux workspace; switching Space (`t3_space_switch`) puts its panes on screen.
   */
  space: Schema.optional(Schema.String),
  /** What the window's sidebar shows: a Space id, "inbox", or "all" (Spaces ignored). */
  view: Schema.optional(SidebarSpaceView),
  /** The panes each other Space keeps for when it is switched to. */
  otherSpaces: Schema.optional(
    Schema.Array(Schema.Struct({ space: Schema.String, panes: PaneSnapshots })).check(
      Schema.isMaxLength(64),
    ),
  ),
});
export type PaneLayoutSnapshot = typeof PaneLayoutSnapshot.Type;

export const PaneReportInput = Schema.Struct({
  clientId: PaneClientId,
  layout: PaneLayoutSnapshot,
});
export type PaneReportInput = typeof PaneReportInput.Type;

export const PaneSubscribeInput = Schema.Struct({ clientId: PaneClientId });
