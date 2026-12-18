import {
  type ServerSettingsError,
  type SidebarSpaceId,
  type SidebarSpaces,
  SidebarSpacesError,
  type SidebarSpacesOperation,
  type SidebarSpacesUpdateResult,
  type SidebarSpaceView,
} from "@t3tools/contracts";
import {
  applySidebarSpacesOperation,
  type DeletedSpace,
  migrateProjectRefs,
  physicalProjectKey,
  placeLaunchedThread,
  type SpaceThread,
} from "@t3tools/shared/sidebarSpaces";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Semaphore from "effect/Semaphore";

import * as ServerSettings from "./serverSettings.ts";

type Change = { readonly state: SidebarSpaces; readonly deleted?: DeletedSpace };

/**
 * The environment's sidebar Spaces, kept in its server settings so every client sees the same
 * ones. Each change runs on the latest stored state under one lock, so two windows and an agent
 * changing Spaces at once never drop each other's writes. The UI and the `t3_space_*` MCP tools
 * both change Spaces here.
 */
export class SidebarSpacesService extends Context.Service<
  SidebarSpacesService,
  {
    readonly read: Effect.Effect<SidebarSpaces, SidebarSpacesError>;
    /** One operation from `SidebarSpacesOperation`, the same set the web UI sends. */
    readonly apply: (
      operation: SidebarSpacesOperation,
    ) => Effect.Effect<SidebarSpacesUpdateResult, SidebarSpacesError>;
    /** Several rules from `@t3tools/shared/sidebarSpaces` as one change, for the MCP tools. */
    readonly modify: (
      change: (state: SidebarSpaces) => Change,
    ) => Effect.Effect<Change, SidebarSpacesError>;
    /** Asks this environment's clients to show `view` once, as an agent-set theme applies once. */
    readonly requestView: (view: SidebarSpaceView) => Effect.Effect<void, SidebarSpacesError>;
  }
>()("t3/sidebarSpaces/SidebarSpacesService") {}

const notSaved = (cause: ServerSettingsError) =>
  new SidebarSpacesError({ message: `Spaces could not be saved: ${cause.message}` });

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const writes = yield* Semaphore.make(1);

  const read = settings.getSettings.pipe(
    Effect.map((current) => current.sidebarSpaces),
    Effect.mapError(notSaved),
  );

  const modify = Effect.fn("SidebarSpacesService.modify")(
    function* (change: (state: SidebarSpaces) => Change) {
      const current = yield* read;
      const next = change(migrateProjectRefs(current));
      if (next.state !== current) {
        yield* settings
          .updateSettings({ sidebarSpaces: next.state })
          .pipe(Effect.mapError(notSaved));
      }
      return next;
    },
    (effect) => writes.withPermits(1)(effect),
  );

  const apply = Effect.fn("SidebarSpacesService.apply")(function* (
    operation: SidebarSpacesOperation,
  ) {
    yield* Effect.annotateCurrentSpan({ "sidebar_spaces.operation": operation._tag });
    const { deleted } = yield* modify((state) => applySidebarSpacesOperation(state, operation));
    return deleted === undefined ? {} : { deleted };
  });

  const requestView = Effect.fn("SidebarSpacesService.requestView")(function* (
    view: SidebarSpaceView,
  ) {
    const at = DateTime.formatIso(yield* DateTime.now);
    yield* settings
      .updateSettings({ sidebarSpaceViewRequest: { view, at } })
      .pipe(Effect.mapError(notSaved));
  });

  // Spaces an earlier build stored under sidebar keys move to machine keys once, at start.
  yield* modify((state) => ({ state })).pipe(Effect.ignoreCause({ log: true }));

  return SidebarSpacesService.of({ read, apply, modify, requestView });
});

export const layer = Layer.effect(SidebarSpacesService, make);

/**
 * A thread on `environmentId` as the Spaces rules see it, by its project's machine key alone: the
 * server cannot see how a device groups projects. Its parent, like in the sidebar, is one level up.
 */
export function spaceThreadOf(
  environmentId: string,
  thread: {
    readonly id: string;
    readonly projectId: string;
    readonly parentThreadId?: string | null | undefined;
  },
): SpaceThread {
  const projectKeys = [physicalProjectKey(environmentId, thread.projectId)];
  const parentId = thread.parentThreadId ?? null;
  return {
    key: `${environmentId}:${thread.id}`,
    projectKeys,
    parent: parentId === null ? null : { key: `${environmentId}:${parentId}`, projectKeys },
  };
}

interface LaunchThread {
  readonly id: string;
  readonly projectId: string;
  readonly lineage?: { readonly parentThreadId: string | null };
}

/**
 * Puts a thread an agent launched in `spaceId`, else in its caller's Space. Best effort: the
 * thread is already running, so a failed save only leaves it where its project puts it.
 */
export const placeAgentLaunchedThread = Effect.fn("SidebarSpaces.placeAgentLaunchedThread")(
  function* (input: {
    readonly environmentId: string;
    readonly launched: LaunchThread;
    readonly callerEnvironmentId: string;
    readonly caller: LaunchThread | undefined;
    readonly spaceId?: SidebarSpaceId | undefined;
  }) {
    const service = yield* Effect.serviceOption(SidebarSpacesService);
    if (Option.isNone(service)) return;
    yield* service.value.modify((state) => {
      const thread = (environmentId: string, shell: LaunchThread) =>
        spaceThreadOf(environmentId, {
          id: shell.id,
          projectId: shell.projectId,
          parentThreadId: shell.lineage?.parentThreadId ?? null,
        });
      return {
        state: placeLaunchedThread(state, {
          launched: thread(input.environmentId, input.launched),
          caller:
            input.caller === undefined ? null : thread(input.callerEnvironmentId, input.caller),
          spaceId: input.spaceId,
        }),
      };
    });
  },
  Effect.ignoreCause({ log: true }),
);
