import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import {
  SPACE_JUMP_KEYBINDING_COMMANDS,
  type ContextMenuItem,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type SidebarSpaceId,
  type ThreadId,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { msg, type M } from "gt-react";
import { useEffect } from "react";
import { create } from "zustand";

import { useComposerDraftStore } from "../../composerDraftStore";
import {
  changeSidebarSpaces,
  readSidebarSpaces,
  readSpaceView,
  useSidebarSpacesState,
  useSidebarSpaceViewRequest,
} from "../../hooks/sidebarSpacesStore";
import { useStableCallback } from "../../hooks/useStableCallback";
import { isInsideKeybindingCapture, registerCommands } from "../../shortcuts/dispatcher";
import type { SidebarProjectSnapshot } from "../../sidebarProjectGrouping";
import {
  cycleSpaceView,
  resolveSpaceView,
  resolveThreadSpace,
  threadInView,
  type SpaceProjectGroup,
  type SpaceThread,
  type SpaceView,
} from "@t3tools/shared/sidebarSpaces";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { randomUUID } from "../../lib/utils";
import { toastManager } from "../ui/toast";

/** Which Space's editor popover is open, and which part of it has focus. */
export const useSpaceEditorStore = create<{
  readonly target: { readonly id: SidebarSpaceId; readonly focus: "name" | "projects" } | null;
}>(() => ({ target: null }));

export function openSpaceEditor(id: SidebarSpaceId, focus: "name" | "projects") {
  useSpaceEditorStore.setState({ target: { id, focus } });
}

/** Adds a Space, shows it, and opens its editor on the name. */
export function createSidebarSpace(name: string): SidebarSpaceId {
  const id: SidebarSpaceId = `space-${randomUUID()}`;
  void changeSidebarSpaces({ _tag: "create", id, name });
  // The project filter and Spaces are separate views; a new Space starts unfiltered.
  useUiStateStore.setState({ sidebarSpaceView: id, sidebarProjectScopeKeys: [] });
  openSpaceEditor(id, "name");
  return id;
}

/** Deletes a Space and offers an Undo toast. Its threads fall back to their project or the Inbox. */
export async function deleteSidebarSpace(id: SidebarSpaceId, m: M) {
  const deleted = (await changeSidebarSpaces({ _tag: "delete", spaceId: id }))?.deleted;
  if (deleted === undefined) return;
  toastManager.add({
    type: "success",
    title: m(msg`Deleted ${{ name: deleted.space.name }}`),
    actionProps: {
      children: m(msg("Undo")),
      onClick: () => void changeSidebarSpaces({ _tag: "restore", deleted }),
    },
  });
}

/** Moves a Space one step left or right in the dot row. */
export function moveSidebarSpace(id: SidebarSpaceId, step: 1 | -1) {
  const index = readSidebarSpaces().spaces.findIndex((space) => space.id === id);
  if (index === -1) return;
  void changeSidebarSpaces({ _tag: "reorder", spaceId: id, index: index + step });
}

// The mounted sidebar's switch, which also clears the project filter and opens the Space's last
// thread. The command palette switches through it.
let mountedSwitch: ((view: SpaceView) => void) | null = null;

/** Switches the sidebar's view the way its Spaces row does. */
export function switchSidebarSpace(view: SpaceView) {
  if (mountedSwitch) mountedSwitch(view);
  else useUiStateStore.setState({ sidebarSpaceView: view });
}

/** The next or previous view, as the `spaces.next` and `spaces.previous` shortcuts step. */
export function stepSidebarSpace(direction: 1 | -1) {
  switchSidebarSpace(cycleSpaceView(readSidebarSpaces(), readSpaceView(), direction));
}

const ATTENTION_STATUSES = new Set(["approval", "input", "action", "request", "failed"]);

function needsAttention(thread: EnvironmentThreadShell): boolean {
  return (
    thread.archivedAt === null &&
    thread.settledOverride !== "settled" &&
    ATTENTION_STATUSES.has(resolveThreadListStatus(thread))
  );
}

/**
 * Opening a thread from the palette, a notification or a link shows its Space, and each Space
 * remembers its last thread. With Spaces ignored ("all") the view stays.
 */
function followRouteThread(thread: SpaceThread) {
  const latest = readSidebarSpaces();
  if (latest.spaces.length === 0) return;
  const placed: SpaceView = resolveThreadSpace(latest, thread) ?? "inbox";
  const lastKeys = useUiStateStore.getState().sidebarSpaceLastThreadKeys;
  const current = readSpaceView();
  const switches = current !== "all" && current !== placed;
  if (!switches && lastKeys[placed] === thread.key) return;
  useUiStateStore.setState({
    ...(switches ? { sidebarSpaceView: placed } : {}),
    sidebarSpaceLastThreadKeys: { ...lastKeys, [placed]: thread.key },
  });
}

interface RouteThread {
  readonly ref: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly parentThreadId: ThreadId | null;
}

/**
 * Spaces for the sidebar: which threads the active view lists, which hidden Spaces need
 * attention, and switching. Opening a thread that lives in another Space switches to it.
 */
export function useSidebarSpaces(input: {
  readonly router: AnyRouter;
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly routeThreadRef: ScopedThreadRef | null;
  readonly routeDraftProjectId: ProjectId | null;
  /** Runs before every switch the user asks for, so a Space starts unfiltered at the top. */
  readonly onSwitch: (view: SpaceView) => void;
}) {
  const { router, projectGroups, threads, routeThreadRef, routeDraftProjectId, onSwitch } = input;
  const state = useSidebarSpacesState();
  const storedView = useUiStateStore((store) => store.sidebarSpaceView);
  const view = resolveSpaceView(state, storedView);
  // The active Space was deleted (here or on another window). Not while settings are still empty
  // on startup, or a reload would forget the active Space.
  const viewMissing = state.spaces.length > 0 && storedView !== view;
  const enabled = state.spaces.length > 0;
  const projectKeyByPhysicalKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjectRefs.map(
        (ref) => [`${ref.environmentId}:${ref.projectId}`, group.projectKey] as const,
      ),
    ),
  );
  // One string for the whole grouping, so the effect below runs when projects are re-keyed, not
  // on every render.
  const groupsJson = JSON.stringify(
    projectGroups.map((group): SpaceProjectGroup => ({
      projectKey: group.projectKey,
      physicalKeys: group.memberProjectRefs.map((ref) => `${ref.environmentId}:${ref.projectId}`),
    })),
  );
  // Also reruns when a project joins a Space, so its machine keys are on record before any re-key.
  const storedProjectKeys = [
    ...new Set([
      ...state.spaces.flatMap((space) => space.projectKeys),
      ...Object.keys(state.projectDefaults),
    ]),
  ].join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- project keys come from the grouping setting and git remotes, which change outside Spaces; stored memberships must follow them or the projects drop to the Inbox
  useEffect(() => {
    if (storedProjectKeys === "") return;
    const groups: SpaceProjectGroup[] = JSON.parse(groupsJson);
    if (groups.length === 0) return;
    void changeSidebarSpaces({ _tag: "reconcileProjectKeys", groups });
  }, [storedProjectKeys, groupsJson]);
  const spaceThreadOf = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    projectId: ProjectId,
    parentThreadId: ThreadId | null,
  ): SpaceThread => {
    const projectKey = projectKeyByPhysicalKey.get(`${environmentId}:${projectId}`) ?? null;
    return {
      key: scopedThreadKey(scopeThreadRef(environmentId, threadId)),
      projectKey,
      parent:
        parentThreadId === null
          ? null
          : { key: scopedThreadKey(scopeThreadRef(environmentId, parentThreadId)), projectKey },
    };
  };
  const shellSpaceThread = (thread: EnvironmentThreadShell) =>
    spaceThreadOf(thread.environmentId, thread.id, thread.projectId, thread.lineage.parentThreadId);
  const showsThread = (thread: EnvironmentThreadShell) =>
    !enabled || threadInView(state, view, shellSpaceThread(thread));
  const showsDraft = (draft: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
  }) =>
    !enabled ||
    threadInView(
      state,
      view,
      spaceThreadOf(draft.environmentId, draft.threadId, draft.projectId, null),
    );
  const spaceOfThread = (thread: EnvironmentThreadShell) =>
    resolveThreadSpace(state, shellSpaceThread(thread));

  const attentionViews = new Set<SpaceView>();
  if (enabled) {
    for (const thread of threads) {
      if (!needsAttention(thread)) continue;
      const placed: SpaceView = spaceOfThread(thread) ?? "inbox";
      if (placed !== view) attentionViews.add(placed);
    }
  }

  const routeKey = routeThreadRef === null ? null : scopedThreadKey(routeThreadRef);
  const routeShell =
    routeKey === null
      ? undefined
      : threads.find(
          (thread) => scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === routeKey,
        );
  const routeThread: RouteThread | null =
    routeThreadRef === null
      ? null
      : routeShell !== undefined
        ? {
            ref: routeThreadRef,
            projectId: routeShell.projectId,
            parentThreadId: routeShell.lineage.parentThreadId,
          }
        : routeDraftProjectId !== null
          ? { ref: routeThreadRef, projectId: routeDraftProjectId, parentThreadId: null }
          : null;
  const routeSpaceThread =
    routeThread === null
      ? null
      : spaceThreadOf(
          routeThread.ref.environmentId,
          routeThread.ref.threadId,
          routeThread.projectId,
          routeThread.parentThreadId,
        );

  // Runs per route, not per placement change, so moving the open thread elsewhere does not
  // drag the sidebar along.
  const routeProjectKey = routeSpaceThread?.projectKey ?? null;
  const routeParentKey = routeSpaceThread?.parent?.key ?? null;
  const routeResolvable = routeSpaceThread !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the route changes from history, links, the palette and notifications; only the sidebar knows the project groups that place its thread
  useEffect(() => {
    if (!routeResolvable || routeKey === null) return;
    followRouteThread({
      key: routeKey,
      projectKey: routeProjectKey,
      parent: routeParentKey === null ? null : { key: routeParentKey, projectKey: routeProjectKey },
    });
  }, [routeKey, routeProjectKey, routeParentKey, routeResolvable]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- when the active Space is deleted, the open thread may now live elsewhere; show the view that holds it instead of hiding it
  useEffect(() => {
    if (!viewMissing) return;
    if (routeResolvable && routeKey !== null) {
      followRouteThread({
        key: routeKey,
        projectKey: routeProjectKey,
        parent:
          routeParentKey === null ? null : { key: routeParentKey, projectKey: routeProjectKey },
      });
    }
    // Still pointing at the deleted Space: the open thread was in the Inbox, or none is open.
    if (readSpaceView() === useUiStateStore.getState().sidebarSpaceView) return;
    useUiStateStore.setState({ sidebarSpaceView: "inbox" });
  }, [viewMissing, routeKey, routeProjectKey, routeParentKey, routeResolvable]);

  const navigateToLastThread = (target: SpaceView) => {
    const latest = readSidebarSpaces();
    if (routeSpaceThread !== null && threadInView(latest, target, routeSpaceThread)) return;
    const lastKey = useUiStateStore.getState().sidebarSpaceLastThreadKeys[target];
    const lastRef = lastKey === undefined ? null : parseScopedThreadKey(lastKey);
    const lastShell =
      lastKey === undefined
        ? undefined
        : threads.find(
            (thread) =>
              thread.archivedAt === null &&
              scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) === lastKey,
          );
    if (lastShell !== undefined && threadInView(latest, target, shellSpaceThread(lastShell))) {
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(scopeThreadRef(lastShell.environmentId, lastShell.id)),
      });
      return;
    }
    const drafts = useComposerDraftStore.getState();
    const draftId = lastRef === null ? null : drafts.getDraftIdByRef(lastRef);
    const draft = draftId === null ? null : drafts.getDraftSession(draftId);
    if (
      draftId !== null &&
      draft !== null &&
      draft.promotedTo == null &&
      threadInView(
        latest,
        target,
        spaceThreadOf(draft.environmentId, draft.threadId, draft.projectId, null),
      )
    ) {
      void router.navigate({ to: "/draft/$draftId", params: { draftId } });
      return;
    }
    void router.navigate({ to: "/" });
  };

  const switchTo = useStableCallback((target: SpaceView) => {
    onSwitch(target);
    const current = readSpaceView();
    if (target === current) return;
    useUiStateStore.setState({ sidebarSpaceView: target });
    if (target !== "all") navigateToLastThread(target);
  });

  const viewRequest = useSidebarSpaceViewRequest();
  const requestedView = viewRequest?.view ?? null;
  const requestedAt = viewRequest?.at ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an agent's t3_space_switch arrives with the server's settings; each request switches this device once, then the user's own switches win
  useEffect(() => {
    if (requestedView === null) return;
    if (requestedAt <= useUiStateStore.getState().sidebarSpaceViewRequestAt) return;
    useUiStateStore.setState({ sidebarSpaceViewRequestAt: requestedAt });
    switchTo(requestedView);
  }, [requestedView, requestedAt, switchTo]);

  const runSpaceCommand = useStableCallback((command: string): boolean => {
    const latest = readSidebarSpaces();
    if (latest.spaces.length === 0) return false;
    if (command === "spaces.inbox") {
      switchTo("inbox");
      return true;
    }
    if (command === "spaces.next" || command === "spaces.previous") {
      switchTo(cycleSpaceView(latest, readSpaceView(), command === "spaces.next" ? 1 : -1));
      return true;
    }
    const index = SPACE_JUMP_KEYBINDING_COMMANDS.indexOf(
      command as (typeof SPACE_JUMP_KEYBINDING_COMMANDS)[number],
    );
    const space = latest.spaces[index];
    if (index === -1 || space === undefined) return false;
    switchTo(space.id);
    return true;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers the Spaces shortcuts with the window key dispatcher, and the switch with the command palette, for as long as the sidebar is mounted
  useEffect(() => {
    mountedSwitch = switchTo;
    const handle = (command: string) => (event: KeyboardEvent) => {
      if (!runSpaceCommand(command)) return false;
      event.preventDefault();
      event.stopPropagation();
    };
    const unregister = registerCommands(
      Object.fromEntries(
        ["spaces.inbox", "spaces.next", "spaces.previous", ...SPACE_JUMP_KEYBINDING_COMMANDS].map(
          (command) => [command, handle(command)],
        ),
      ),
      { when: (event) => !event.repeat && !isInsideKeybindingCapture(event.target) },
    );
    return () => {
      unregister();
      if (mountedSwitch === switchTo) mountedSwitch = null;
    };
  }, [runSpaceCommand, switchTo]);

  return {
    state,
    view,
    enabled,
    attentionViews,
    showsThread,
    showsDraft,
    spaceThreadOf,
    shellSpaceThread,
    switchTo,
  };
}

export type MoveToSpaceMenuId = `move-space:${string}`;

export function isMoveToSpaceMenuId(id: string): id is MoveToSpaceMenuId {
  return id.startsWith("move-space:");
}

/** "Move to Space" for a thread's context menu, placed after the organize group. */
export function withMoveToSpaceMenu<T extends string>(
  items: ReadonlyArray<ContextMenuItem<T>>,
  thread: SpaceThread,
  m: M,
): ReadonlyArray<ContextMenuItem<T | MoveToSpaceMenuId>> {
  const state = readSidebarSpaces();
  if (state.spaces.length === 0) return items;
  const placed = resolveThreadSpace(state, thread);
  const moveItem: ContextMenuItem<MoveToSpaceMenuId> = {
    id: "move-space:menu",
    label: m(msg("Move to Space")),
    children: [
      { id: "move-space:inbox", label: m(msg("Inbox")), checked: placed === null },
      ...state.spaces.map((space) => ({
        id: `move-space:${space.id}` as const,
        label: space.name,
        checked: placed === space.id,
      })),
      ...(Object.hasOwn(state.threadOverrides, thread.key)
        ? [
            {
              id: "move-space:inherit" as const,
              label: m(msg("Follow project default")),
              separatorBefore: true,
            },
          ]
        : []),
    ],
  };
  const renameIndex = items.findIndex((item) => item.id === "rename");
  const groupEnd = items.findIndex((item, index) => index > renameIndex && item.separatorBefore);
  const at = renameIndex === -1 || groupEnd === -1 ? items.length : groupEnd;
  return [...items.slice(0, at), moveItem, ...items.slice(at)];
}

export function runMoveToSpace(thread: SpaceThread, id: MoveToSpaceMenuId) {
  const target = id.slice("move-space:".length);
  const to =
    target === "inherit" || target === "inbox"
      ? target
      : readSidebarSpaces().spaces.find((space) => space.id === target)?.id;
  if (to === undefined) return;
  void changeSidebarSpaces({
    _tag: "moveThreads",
    threads: [{ key: thread.key, projectKey: thread.projectKey }],
    to,
  });
}

export type ProjectSpacesMenuId = `project-space:${"member" | "default"}:${SidebarSpaceId}`;

export function isProjectSpacesMenuId(id: string): id is ProjectSpacesMenuId {
  return id.startsWith("project-space:");
}

/** A project header's "Spaces" submenu: membership per Space, then its default among them. */
export function buildProjectSpacesMenu(
  projectKey: string,
  m: M,
): ReadonlyArray<ContextMenuItem<ProjectSpacesMenuId | "project-space:menu">> {
  const state = readSidebarSpaces();
  if (state.spaces.length === 0) return [];
  const members = state.spaces.filter((space) => space.projectKeys.includes(projectKey));
  return [
    {
      id: "project-space:menu",
      label: m(msg("Spaces")),
      children: [
        ...state.spaces.map((space) => ({
          id: `project-space:member:${space.id}` as const,
          label: space.name,
          checked: space.projectKeys.includes(projectKey),
        })),
        ...members.map((space, index) => ({
          id: `project-space:default:${space.id}` as const,
          label: m(msg`Default: ${{ name: space.name }}`),
          checked: state.projectDefaults[projectKey] === space.id,
          separatorBefore: index === 0,
        })),
      ],
    },
  ];
}

export function runProjectSpacesMenu(projectKey: string, id: ProjectSpacesMenuId) {
  const [, kind, spaceId] = id.split(":") as [
    "project-space",
    "member" | "default",
    SidebarSpaceId,
  ];
  if (kind === "default") {
    void changeSidebarSpaces({ _tag: "setProjectDefault", spaceId, projectKey });
    return;
  }
  const member = readSidebarSpaces()
    .spaces.find((space) => space.id === spaceId)
    ?.projectKeys.includes(projectKey);
  void changeSidebarSpaces({
    _tag: "setProjectMembership",
    spaceId,
    projectKey,
    member: member !== true,
  });
}
