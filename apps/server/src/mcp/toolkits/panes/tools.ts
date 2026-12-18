import { OrchestratorMcpFailure, PaneLayoutSnapshot, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as PaneRelay from "../../../panes/PaneRelay.ts";

// One tool with an action keeps the advertised tool list small.
const PanesTool = Tool.make("t3_panes", {
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    PaneRelay.PaneRelay,
  ],
  description:
    "Arrange split panes in the T3 Code window the user used last, only when asked. `read` returns its layout: the panes of the sidebar Space on screen (`space`), plus the panes each other Space keeps (`otherSpaces`); switch Space with `t3_space_switch` to act on those. `open` shows `threadId` (with `split`, beside the focused pane), `focus` and `close` act on the pane showing it, `zoom`/`unzoom` show only the focused pane or all, `jump_attention` goes to the next thread waiting on the user. Up to 4 panes.",
  parameters: Schema.Struct({
    action: Schema.Literals(["read", "open", "focus", "close", "zoom", "unzoom", "jump_attention"]),
    threadId: Schema.optional(ThreadId),
    split: Schema.optional(Schema.Literals(["right", "down"])),
  }),
  success: Schema.Struct({ layout: Schema.NullOr(PaneLayoutSnapshot) }),
}).annotate(Tool.Destructive, false);

export const PanesToolkit = Toolkit.make(PanesTool);
