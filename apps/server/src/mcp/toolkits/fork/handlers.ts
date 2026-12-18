import { ForkGateError, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as ForkGate from "../../../fork/ForkGate.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { ForkToolkit } from "./tools.ts";

export const layer = McpToolAccess.toLayer(ForkToolkit, {
  t3_fork_status: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      return yield* (yield* ForkGate.ForkGate).status;
    }),
  ),
  t3_fork_release: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const gate = yield* ForkGate.ForkGate;
        const { action, upstream, sha, override } = input;
        if (action === "sync") return yield* gate.release({ action });
        if (action === "verify") {
          return yield* gate.release({ action, ...(upstream === undefined ? {} : { upstream }) });
        }
        if (sha === undefined) {
          return yield* new ForkGateError({ message: "`approve` needs the `sha` to approve." });
        }
        return yield* gate.release({
          action,
          sha,
          ...(override === undefined ? {} : { override }),
        });
      }).pipe(
        Effect.map((message) => ({ message })),
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
        ),
      ),
    { linkedCallers: { refused: "release fork builds" } },
  ),
});
