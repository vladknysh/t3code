import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ForkGate from "../../../fork/forkGate.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ForkToolkit } from "./tools.ts";

const refuse = (error: unknown) =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: error instanceof Error ? error.message : String(error),
  });

export const layer = McpToolAccess.toLayer(ForkToolkit, {
  t3_fork_status: McpToolAccess.reads(() =>
    Effect.tryPromise({ try: () => ForkGate.readStatus(), catch: refuse }),
  ),
  t3_fork_release: McpToolAccess.writes(
    (input) =>
      Effect.try({
        try: () => {
          switch (input.action) {
            case "verify": {
              const { session } = ForkGate.startRun("verify", {
                upstream: input.upstream === true,
              });
              return {
                message: `Verify started in tmux ${session}. Follow it with t3_fork_status.`,
              };
            }
            case "approve": {
              if (!input.sha) throw new Error("`approve` needs the `sha` to approve.");
              return { message: ForkGate.approve(input.sha, input.override) };
            }
            case "sync": {
              const { session } = ForkGate.startRun("sync");
              return {
                message: `Sync started in tmux ${session}. Other machines install first; this one restarts last.`,
              };
            }
          }
        },
        catch: refuse,
      }),
    { linkedCallers: { refused: "release fork builds" } },
  ),
});
