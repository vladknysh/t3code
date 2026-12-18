import { OrchestratorMcpFailure, QuickList } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as QuickLists from "../../../quickLists.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { QuickListsToolkit } from "./tools.ts";

const decodeQuickList = Schema.decodeUnknownEffect(QuickList);

const refused = (error: QuickLists.QuickListError) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

/** Holds the calling thread's lock, as other environment writes do, so a turn ends after it. */
const asCaller = Effect.fn("quickLists.asCaller")(function* <A, E, R>(
  write: Effect.Effect<A, E, R>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  return yield* scope.thread === undefined
    ? write
    : executor.withLock(scope.thread.threadId, write);
});

export const layer = McpToolAccess.toLayer(QuickListsToolkit, {
  t3_quick_lists_read: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const quickLists = yield* QuickLists.QuickListService;
      return { quickLists: yield* quickLists.list.pipe(Effect.mapError(refused)) };
    }),
  ),
  t3_quick_list_save: McpToolAccess.writesEnvironment(({ list: input, shortcut }, check) =>
    Effect.gen(function* () {
      const list = yield* decodeQuickList(input).pipe(
        Effect.mapError(
          (error) =>
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `The quick list is not valid: ${error.message}`,
            }),
        ),
      );
      const quickLists = yield* QuickLists.QuickListService;
      return yield* asCaller(
        // The turn may have ended, or the thread's modes changed, while this waited for the lock.
        check.pipe(
          Effect.andThen(quickLists.save({ list, shortcut }).pipe(Effect.mapError(refused))),
        ),
      );
    }),
  ),
  t3_quick_list_delete: McpToolAccess.writesEnvironment(({ id }, check) =>
    Effect.gen(function* () {
      const quickLists = yield* QuickLists.QuickListService;
      yield* asCaller(
        check.pipe(Effect.andThen(quickLists.remove(id).pipe(Effect.mapError(refused)))),
      );
      return { deleted: id };
    }),
  ),
});
