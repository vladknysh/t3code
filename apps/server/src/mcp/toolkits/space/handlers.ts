import {
  isListedThreadLineage,
  OrchestratorMcpFailure,
  type SidebarSpaceId,
  type SidebarSpaces as SidebarSpacesState,
  type SidebarSpacesError,
} from "@t3tools/contracts";
import {
  physicalProjectKey,
  reorderSpace,
  resolveThreadSpace,
  restoreSpace,
  setProjectDefaultSpace,
  setProjectInSpace,
  updateSpace,
  createSpace,
} from "@t3tools/shared/sidebarSpaces";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as PaneRelay from "../../../panes/PaneRelay.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as SidebarSpaces from "../../../sidebarSpaces.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";
import { SpaceToolkit } from "./tools.ts";

const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const notSaved = (_error: SidebarSpacesError) => unavailable();

const spaces = Effect.gen(function* () {
  const service = yield* SidebarSpaces.SidebarSpacesService;
  const state = yield* service.read.pipe(Effect.mapError(notSaved));
  return { service, state };
});

const requireSpace = (state: SidebarSpacesState, spaceId: SidebarSpaceId) =>
  state.spaces.some((space) => space.id === spaceId)
    ? Effect.void
    : Effect.fail(invalid(`No Space has the id ${spaceId}. List them with t3_space_list.`));

export const layer = McpToolAccess.toLayer(SpaceToolkit, {
  t3_space_list: McpToolAccess.reads(() =>
    Effect.gen(function* () {
      const { scope, threads, caller } = yield* loadCaller();
      const { state } = yield* spaces;
      const projects = yield* (yield* ProjectService.ProjectService).snapshot.pipe(
        Effect.mapError(unavailable),
      );
      const shells = yield* threads.listActiveShellIndex().pipe(Effect.mapError(unavailable));
      const counts = new Map<SidebarSpaceId | null, number>();
      for (const shell of shells) {
        if (!isListedThreadLineage(shell.lineage)) continue;
        const placed = resolveThreadSpace(
          state,
          SidebarSpaces.spaceThreadOf(scope.environmentId, {
            id: shell.id,
            projectId: shell.projectId,
            parentThreadId: shell.lineage.parentThreadId,
          }),
        );
        counts.set(placed, (counts.get(placed) ?? 0) + 1);
      }
      const live = projects.projects.filter((project) => project.deletedAt === null);
      const windows = yield* (yield* PaneRelay.PaneRelay).readAll;
      const onScreen = windows.flatMap((layout) =>
        layout.view === undefined
          ? []
          : [
              {
                view: layout.view,
                openThreadIds: [...new Set(layout.panes.flatMap((pane) => pane.threadIds))],
              },
            ],
      );
      const thisThread =
        caller === undefined
          ? undefined
          : {
              threadId: caller.id,
              space:
                resolveThreadSpace(
                  state,
                  SidebarSpaces.spaceThreadOf(scope.environmentId, {
                    id: caller.id,
                    projectId: caller.projectId,
                    parentThreadId: caller.lineage.parentThreadId,
                  }),
                ) ?? ("inbox" as const),
            };
      return {
        onScreen,
        ...(thisThread === undefined ? {} : { thisThread }),
        environmentId: scope.environmentId,
        spaces: state.spaces.map((space) => ({
          id: space.id,
          name: space.name,
          color: space.color,
          ...(space.icon === undefined ? {} : { icon: space.icon }),
          projects: live.flatMap((project) => {
            const key = physicalProjectKey(scope.environmentId, project.id);
            return space.projectKeys.includes(key)
              ? [
                  {
                    projectId: project.id,
                    title: project.title,
                    isDefault: state.projectDefaults[key] === space.id,
                  },
                ]
              : [];
          }),
          threadCount: counts.get(space.id) ?? 0,
        })),
        inboxThreadCount: counts.get(null) ?? 0,
      };
    }),
  ),
  t3_space_update: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const { service, state } = yield* spaces;
      if (input.restore !== undefined) {
        const deleted = input.restore;
        yield* service
          .modify((current) => ({ state: restoreSpace(current, deleted) }))
          .pipe(Effect.mapError(notSaved));
        return { spaceId: deleted.space.id };
      }
      if (input.spaceId === undefined) {
        if (input.name === undefined) return yield* invalid("A new Space needs a `name`.");
        if (input.delete === true) return yield* invalid("`delete` needs a `spaceId`.");
        const random = yield* SecureRandom.SecureRandom;
        const spaceId: SidebarSpaceId = `space-${yield* random.uuidV4()}`;
        const { name, color, position } = input;
        const icon = input.icon ?? undefined;
        yield* service
          .modify((current) => {
            const created = createSpace(current, { id: spaceId, name, color, icon });
            return {
              state: position === undefined ? created : reorderSpace(created, spaceId, position),
            };
          })
          .pipe(Effect.mapError(notSaved));
        return { spaceId };
      }
      const spaceId = input.spaceId;
      yield* requireSpace(state, spaceId);
      if (input.delete === true) {
        const { deleted } = yield* service
          .apply({ _tag: "delete", spaceId })
          .pipe(Effect.mapError(notSaved));
        return deleted === undefined ? { spaceId } : { spaceId, deleted };
      }
      const { name, color, icon, position } = input;
      yield* service
        .modify((current) => {
          const updated = updateSpace(current, spaceId, { name, color, icon });
          return {
            state: position === undefined ? updated : reorderSpace(updated, spaceId, position),
          };
        })
        .pipe(Effect.mapError(notSaved));
      return { spaceId };
    }),
  ),
  t3_space_projects: McpToolAccess.writesEnvironment(({ spaceId, projectIds, action }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const { service, state } = yield* spaces;
      yield* requireSpace(state, spaceId);
      const projects = yield* ProjectService.ProjectService;
      for (const projectId of projectIds) {
        const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
        if (Option.isNone(project) || project.value.deletedAt !== null)
          return yield* invalid(`No project has the id ${projectId}.`);
      }
      const keys = projectIds.map((projectId) =>
        physicalProjectKey(scope.environmentId, projectId),
      );
      yield* service
        .modify((current) => ({
          state:
            action === "setDefault"
              ? setProjectDefaultSpace(current, keys, spaceId)
              : setProjectInSpace(current, spaceId, keys, action === "add"),
        }))
        .pipe(Effect.mapError(notSaved));
      return { spaceId };
    }),
  ),
  t3_space_move_threads: McpToolAccess.writesThreads(
    ({ threadIds }) => threadIds ?? [undefined],
    ({ threadIds, to }) =>
      Effect.gen(function* () {
        const { scope, threads } = yield* loadCaller();
        const ids = threadIds ?? (scope.thread === undefined ? [] : [scope.thread.threadId]);
        if (ids.length === 0) return yield* invalid("Give `threadIds`: this call has no thread.");
        const { service, state } = yield* spaces;
        if (to !== "inbox" && to !== "inherit") yield* requireSpace(state, to);
        for (const threadId of ids) {
          const shell = yield* threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
          if (shell === null || shell.deletedAt !== null)
            return yield* invalid(`No thread has the id ${threadId}.`);
        }
        yield* service
          .apply({
            _tag: "moveThreads",
            threads: ids.map((id) => ({ key: `${scope.environmentId}:${id}` })),
            to,
          })
          .pipe(Effect.mapError(notSaved));
        return { moved: ids.length };
      }),
  ),
  t3_space_switch: McpToolAccess.writesEnvironment(({ to }) =>
    Effect.gen(function* () {
      const { service, state } = yield* spaces;
      if (to !== "inbox" && to !== "all") yield* requireSpace(state, to);
      yield* service.requestView(to).pipe(Effect.mapError(notSaved));
      return { to };
    }),
  ),
});
