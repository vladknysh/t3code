import { OrchestratorMcpFailure, type PaneIntent, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PaneRelay from "../../../panes/PaneRelay.ts";
import { PanesToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

function toIntent(input: {
  readonly action: "open" | "focus" | "close" | "zoom" | "unzoom" | "jump_attention";
  readonly threadId?: ThreadId | undefined;
  readonly split?: "right" | "down" | undefined;
}): PaneIntent | string {
  const { action, threadId, split } = input;
  switch (action) {
    case "zoom":
    case "unzoom":
      return { _tag: "zoom", on: action === "zoom" };
    case "jump_attention":
      return { _tag: "jumpToAttention" };
    default:
      if (threadId === undefined) return `\`${action}\` needs \`threadId\`.`;
      return action === "open"
        ? { _tag: "open", threadId, ...(split === undefined ? {} : { split }) }
        : { _tag: action, threadId };
  }
}

export const layer = McpToolAccess.toLayer(PanesToolkit, {
  t3_panes: McpToolAccess.writes(
    ({ action, threadId, split }) =>
      Effect.gen(function* () {
        const relay = yield* PaneRelay.PaneRelay;
        if (action === "read") return { layout: yield* relay.read };
        const intent = toIntent({ action, threadId, split });
        if (typeof intent === "string") return yield* invalid(intent);
        if (!(yield* relay.send(intent))) {
          return yield* invalid(
            "No T3 Code window is connected to this machine. Ask the user to open one.",
          );
        }
        return { layout: yield* relay.read };
      }),
    { linkedCallers: { refused: "arrange this machine's panes" } },
  ),
});
