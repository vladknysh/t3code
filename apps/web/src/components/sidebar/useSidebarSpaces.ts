import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useAtomValue } from "@effect/atom-react";
import {
  SPACE_JUMP_KEYBINDING_COMMANDS,
  type ContextMenuItem,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  type SidebarSpaceId,
  type SidebarSpaces,
  type ThreadId,
  isListedThreadLineage,
  threadStarterId,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { activeTab, focusedPane } from "../../threadPanes/paneLayout";
import { showPaneTab } from "../../threadPanes/paneActions";
import {
  isOpenInSpacePanes,
  markSpaceSwitchFollowsRoute,
  readLayout,
} from "../../threadPanes/threadPanesStore";
import { msg, useGT, type M } from "gt-react";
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
  physicalProjectKey,
  projectDefaultSpace,
  projectInSpace,
  resolveSpaceView,
  resolveThreadSpace,
  threadInView,
  type SpaceThread,
  type SpaceView,
} from "@t3tools/shared/sidebarSpaces";
import { buildThreadRouteParams } from "../../threadRoutes";
import { useUiStateStore } from "../../uiStateStore";
import { randomUUID } from "../../lib/utils";
import { toastManager } from "../ui/toast";
import {
  type AttentionCounts,
  needsYouThreadKeysAtom,
  threadBucketByKeyAtom,
} from "./SidebarAttentionCount";
import type { ThreadFinderScope } from "../threadFinder";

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

/**
 * Opening a thread from the palette, a notification or a link shows its Space (with that Space's
 * own panes), and each Space remembers its last thread. With Spaces ignored ("all") the view
 * stays. A thread already open in this Space's panes stays here: focusing a pane never switches.
 */
function followRouteThread(thread: SpaceThread) {
  const latest = readSidebarSpaces();
  if (latest.spaces.length === 0) return;
  if (isOpenInSpacePanes(thread.key)) return;
  const placed: SpaceView = resolveThreadSpace(latest, thread) ?? "inbox";
  const lastKeys = useUiStateStore.getState().sidebarSpaceLastThreadKeys;
  const current = readSpaceView();
  const switches = current !== "all" && current !== placed;
  if (!switches && lastKeys[placed] === thread.key) return;
  if (switches) markSpaceSwitchFollowsRoute(thread.key);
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
  const needsYouKeys = useAtomValue(needsYouThreadKeysAtom);
  const bucketByKey = useAtomValue(threadBucketByKeyAtom);
  const storedView = useUiStateStore((store) => store.sidebarSpaceView);
  const view = resolveSpaceView(state, storedView);
  // The active Space was deleted (here or on another window). Not while settings are still empty
  // on startup, or a reload would forget the active Space.
  const viewMissing = state.spaces.length > 0 && storedView !== view;
  const enabled = state.spaces.length > 0;
  // A thread's project as this device groups it: all the machine keys listed under it.
  const groupKeysByMachineKey = new Map(
    projectGroups.flatMap((group) => {
      const keys = sidebarProjectMachineKeys(group);
      return keys.map((key) => [key, keys] as const);
    }),
  );
  const spaceThreadOf = (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    projectId: ProjectId,
    parentThreadId: ThreadId | null,
  ): SpaceThread => {
    const projectKeys =
      groupKeysByMachineKey.get(physicalProjectKey(environmentId, projectId)) ?? [];
    return {
      key: scopedThreadKey(scopeThreadRef(environmentId, threadId)),
      projectKeys,
      parent:
        parentThreadId === null
          ? null
          : { key: scopedThreadKey(scopeThreadRef(environmentId, parentThreadId)), projectKeys },
    };
  };
  // A thread inherits its Space from the thread it nests under in the sidebar.
  const shellSpaceThread = (thread: EnvironmentThreadShell) =>
    spaceThreadOf(
      thread.environmentId,
      thread.id,
      thread.projectId,
      threadStarterId(thread) ?? thread.lineage.parentThreadId,
    );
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
  // Open (not settled) threads per Space, and the active Space's status counts by the footer's
  // rules, so the Space line and the footer chip never disagree.
  const openThreadCounts = new Map<SpaceView, number>();
  const viewCounts = { needsYou: 0, done: 0, working: 0, waiting: 0 };
  if (enabled) {
    for (const thread of threads) {
      if (thread.archivedAt !== null || !isListedThreadLineage(thread.lineage)) continue;
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      const placed: SpaceView = spaceOfThread(thread) ?? "inbox";
      if (thread.settledOverride !== "settled") {
        openThreadCounts.set(placed, (openThreadCounts.get(placed) ?? 0) + 1);
      }
      if (placed === view) {
        const bucket = bucketByKey.get(key);
        if (bucket !== undefined) viewCounts[bucket] += 1;
      }
      // The footer's "needs you" rule, so a Space pip and the footer count never disagree.
      if (needsYouKeys.has(key) && placed !== view) attentionViews.add(placed);
    }
  }
  const activeViewCounts: AttentionCounts = viewCounts;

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
  // One string, so the effects below run per route, not per render.
  const routeProjectKeys = routeSpaceThread?.projectKeys.join("\n") ?? "";
  const routeParentKey = routeSpaceThread?.parent?.key ?? null;
  const routeResolvable = routeSpaceThread !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the route changes from history, links, the palette and notifications; only the sidebar knows the project groups that place its thread
  useEffect(() => {
    if (!routeResolvable || routeKey === null) return;
    followRouteThread({
      key: routeKey,
      projectKeys: splitKeys(routeProjectKeys),
      parent:
        routeParentKey === null
          ? null
          : { key: routeParentKey, projectKeys: splitKeys(routeProjectKeys) },
    });
  }, [routeKey, routeProjectKeys, routeParentKey, routeResolvable]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- when the active Space is deleted, the open thread may now live elsewhere; show the view that holds it instead of hiding it
  useEffect(() => {
    if (!viewMissing) return;
    if (routeResolvable && routeKey !== null) {
      followRouteThread({
        key: routeKey,
        projectKeys: splitKeys(routeProjectKeys),
        parent:
          routeParentKey === null
            ? null
            : { key: routeParentKey, projectKeys: splitKeys(routeProjectKeys) },
      });
    }
    // Still pointing at the deleted Space: the open thread was in the Inbox, or none is open.
    if (readSpaceView() === useUiStateStore.getState().sidebarSpaceView) return;
    useUiStateStore.setState({ sidebarSpaceView: "inbox" });
  }, [viewMissing, routeKey, routeProjectKeys, routeParentKey, routeResolvable]);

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

  // The view change already swapped in the target's panes; the route follows their focused tab.
  const showSpacePanes = (target: SpaceView) => {
    const tab = activeTab(focusedPane(readLayout()));
    if (tab !== null) showPaneTab(tab);
    else if (target !== "all") navigateToLastThread(target);
  };

  const switchTo = useStableCallback((target: SpaceView) => {
    onSwitch(target);
    const current = readSpaceView();
    if (target === current) return;
    useUiStateStore.setState({ sidebarSpaceView: target });
    showSpacePanes(target);
  });

  const viewRequest = useSidebarSpaceViewRequest();
  const requestedView = viewRequest?.view ?? null;
  const requestedAt = viewRequest?.at ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an agent's t3_space_switch arrives with the server's settings; each request switches this device once, then the user's own switches win
  useEffect(() => {
    if (requestedView === null) return;
    const seenAt = useUiStateStore.getState().sidebarSpaceViewRequestAt;
    if (requestedAt <= seenAt) return;
    // A device that never saw a request takes the current one as seen: it predates this device.
    // An agent's switch shows that Space and its own panes, like a click; the filters stay.
    const switches = seenAt !== "" && requestedView !== readSpaceView();
    useUiStateStore.setState({
      sidebarSpaceViewRequestAt: requestedAt,
      ...(switches ? { sidebarSpaceView: requestedView } : {}),
    });
    if (switches) showSpacePanes(requestedView);
  }, [requestedView, requestedAt, showSpacePanes]);

  const gt = useGT();
  const runSpaceCommand = useStableCallback((command: string): boolean => {
    const latest = readSidebarSpaces();
    if (command === "spaces.new") {
      createSidebarSpace(gt`Space ${{ number: latest.spaces.length + 1 }}`);
      return true;
    }
    if (latest.spaces.length === 0) return false;
    if (command === "spaces.rename") {
      const current = readSpaceView();
      const space = latest.spaces.find((candidate) => candidate.id === current);
      if (space === undefined) return false;
      openSpaceEditor(space.id, "name");
      return true;
    }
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
        [
          "spaces.new",
          "spaces.rename",
          "spaces.inbox",
          "spaces.next",
          "spaces.previous",
          ...SPACE_JUMP_KEYBINDING_COMMANDS,
        ].map((command) => [command, handle(command)]),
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
    openThreadCounts,
    activeViewCounts,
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

/**
 * Cmd+K's default scope while a Space (or the Inbox) is active and no thread is open: the threads
 * that Space shows in the sidebar. Null with no Spaces or on "All".
 */
export function spaceFinderScope(
  state: SidebarSpaces,
  view: SpaceView,
  projectGroups: readonly SidebarProjectSnapshot[],
  inboxLabel: string,
): ThreadFinderScope | null {
  if (state.spaces.length === 0 || view === "all") return null;
  const label =
    view === "inbox" ? inboxLabel : (state.spaces.find((space) => space.id === view)?.name ?? "");
  const groupKeys = new Map(
    projectGroups.flatMap((group) => {
      const keys = sidebarProjectMachineKeys(group);
      return keys.map((key) => [key, keys] as const);
    }),
  );
  return {
    label,
    includes: (thread) => {
      const projectKeys =
        groupKeys.get(physicalProjectKey(thread.environmentId, thread.projectId)) ?? [];
      const key = (id: ThreadId) => scopedThreadKey(scopeThreadRef(thread.environmentId, id));
      return threadInView(state, view, {
        key: key(thread.id),
        projectKeys,
        parent:
          thread.parentThreadId === null ? null : { key: key(thread.parentThreadId), projectKeys },
      });
    },
  };
}

/** A sidebar project's machine keys, which Spaces store it by. */
export function sidebarProjectMachineKeys(group: SidebarProjectSnapshot): string[] {
  return group.memberProjectRefs.map((ref) => physicalProjectKey(ref.environmentId, ref.projectId));
}

const splitKeys = (joined: string) => (joined === "" ? [] : joined.split("\n"));

/** Moves `thread`, and the threads nested under it (`nestedKeys`), to the picked Space. */
export function runMoveToSpace(
  thread: SpaceThread,
  id: MoveToSpaceMenuId,
  nestedKeys: readonly string[] = [],
) {
  const target = id.slice("move-space:".length);
  const to =
    target === "inherit" || target === "inbox"
      ? target
      : readSidebarSpaces().spaces.find((space) => space.id === target)?.id;
  if (to === undefined) return;
  void changeSidebarSpaces({
    _tag: "moveThreads",
    threads: [thread.key, ...nestedKeys].map((key) => ({ key })),
    to,
  });
}

export type ProjectSpacesMenuId = `project-space:${"member" | "default"}:${SidebarSpaceId}`;

export function isProjectSpacesMenuId(id: string): id is ProjectSpacesMenuId {
  return id.startsWith("project-space:");
}

/** A project header's "Spaces" submenu: membership per Space, then its default among them. */
export function buildProjectSpacesMenu(
  projectKeys: readonly string[],
  m: M,
): ReadonlyArray<ContextMenuItem<ProjectSpacesMenuId | "project-space:menu">> {
  const state = readSidebarSpaces();
  if (state.spaces.length === 0) return [];
  const members = state.spaces.filter((space) => projectInSpace(space, projectKeys));
  const defaultSpace = projectDefaultSpace(state, projectKeys);
  return [
    {
      id: "project-space:menu",
      label: m(msg("Spaces")),
      children: [
        ...state.spaces.map((space) => ({
          id: `project-space:member:${space.id}` as const,
          label: space.name,
          checked: projectInSpace(space, projectKeys),
        })),
        ...members.map((space, index) => ({
          id: `project-space:default:${space.id}` as const,
          label: m(msg`Default: ${{ name: space.name }}`),
          checked: defaultSpace === space.id,
          separatorBefore: index === 0,
        })),
      ],
    },
  ];
}

export function runProjectSpacesMenu(projectKeys: readonly string[], id: ProjectSpacesMenuId) {
  const [, kind, spaceId] = id.split(":") as [
    "project-space",
    "member" | "default",
    SidebarSpaceId,
  ];
  if (kind === "default") {
    void changeSidebarSpaces({ _tag: "setProjectDefault", spaceId, projectKeys: [...projectKeys] });
    return;
  }
  const space = readSidebarSpaces().spaces.find((candidate) => candidate.id === spaceId);
  void changeSidebarSpaces({
    _tag: "setProjectMembership",
    spaceId,
    projectKeys: [...projectKeys],
    member: space === undefined || !projectInSpace(space, projectKeys),
  });
}
