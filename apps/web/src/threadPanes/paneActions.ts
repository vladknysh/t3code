import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  KeybindingCommand,
  PaneIntent,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { AnyRouter } from "@tanstack/react-router";
import { msg, mSource, type M } from "gt-react";

import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { useComposerDraftStore } from "../composerDraftStore";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { createNewThreadHandler } from "../hooks/useHandleNewThread";
import { type CommandHandler, registerCommands } from "../shortcuts/dispatcher";
import { readThreadShell, readThreadShells } from "../state/entities";
import { buildThreadRouteParams, resolveThreadRouteTarget } from "../threadRoutes";
import { resolvePaneAttention, paneAttentionRank } from "./paneAttention";
import {
  activeTab,
  closePane,
  closeTab,
  findPane,
  findTab,
  focusedPane,
  insertTab,
  isMultiPaneLayout,
  listPanes,
  MAX_PANES,
  neighborPane,
  paneTabKey,
  removeTabByKey,
  type PaneDirection,
  type PaneLayout,
  type PaneTab,
  type SplitDirection,
} from "./paneLayout";
import {
  commitLayout,
  readLayout,
  cancelSplit,
  requestSplit,
  setZoomed,
  useThreadPanesStore,
} from "./threadPanesStore";

/**
 * What the pane bar, the command palette, the sidebar and the keyboard do to panes. Focus and tab
 * changes go through the router, since the route is the focused pane's active tab; the layout
 * follows it in `ThreadPaneRouteSync`.
 */
let router: AnyRouter | null = null;
// The app's message resolver, handed over at install so toasts follow the language on screen.
let m: M = mSource;

// Focus that a Tab press moves into a pane focuses that pane; focus a chat restores by itself
// (closing Settings, a dialog) must not, even though browsers mark both as focus-visible.
let lastTabKeyAt = Number.NEGATIVE_INFINITY;
const TAB_FOCUS_WINDOW_MS = 300;

export function focusFollowsTabKey(): boolean {
  return performance.now() - lastTabKeyAt < TAB_FOCUS_WINDOW_MS;
}

function navigateToTab(tab: PaneTab, replace: boolean): Promise<void> {
  if (router === null) return Promise.resolve();
  return tab.kind === "server"
    ? router.navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(tab.threadRef),
        replace,
      })
    : router.navigate({ to: "/draft/$draftId", params: { draftId: tab.draftId }, replace });
}

function readRouteTarget(): PaneTab | null {
  return router === null
    ? null
    : resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
}

export function focusPaneById(paneId: string): void {
  const pane = findPane(readLayout(), paneId);
  const tab = pane === null ? null : activeTab(pane);
  if (tab !== null) void navigateToTab(tab, true);
}

function activatePaneTab(paneId: string, index: number): void {
  const tab = findPane(readLayout(), paneId)?.tabs[index];
  if (tab !== undefined) void navigateToTab(tab, true);
}

/** Shows a tab, focusing its pane. */
export function showPaneTab(tab: PaneTab): void {
  void navigateToTab(tab, true);
}

/**
 * Leaves the tab first and drops it after: dropped while still the route, the route would put it
 * straight back into the focused pane.
 */
async function leaveThenCommit(next: PaneLayout, update: (layout: PaneLayout) => PaneLayout) {
  const routeKey = readRouteTarget();
  const after = activeTab(focusedPane(next));
  const routeStays =
    routeKey !== null && after !== null && paneTabKey(routeKey) === paneTabKey(after);
  if (!routeStays) {
    if (after !== null) await navigateToTab(after, true);
    else await router?.navigate({ to: "/", replace: true });
  }
  commitLayout(update(readLayout()));
}

/** Closes a tab by its thread, so a tab bar drawn from a newer layout closes the one clicked. */
export function closePaneTabByKey(key: string): void {
  const layout = readLayout();
  const found = findTab(layout, key);
  if (found === null) return;
  void leaveThenCommit(closeTab(layout, found.paneId, found.index), (current) =>
    removeTabByKey(current, key),
  );
}

export function closePaneById(paneId: string): void {
  const layout = readLayout();
  if (findPane(layout, paneId) === null || listPanes(layout.root).length === 1) return;
  void leaveThenCommit(closePane(layout, paneId), (current) => closePane(current, paneId));
}

function closeFocusedTab(): boolean {
  const layout = readLayout();
  const tab = activeTab(focusedPane(layout));
  // The single thread view has nothing to close into.
  if (tab === null || !isMultiPaneLayout(layout)) return false;
  closePaneTabByKey(paneTabKey(tab));
  return true;
}

function canSplit(): boolean {
  return listPanes(readLayout().root).length < MAX_PANES;
}

function refuseSplit(): boolean {
  if (canSplit()) return false;
  toastManager.add(
    stackedThreadToast({
      type: "info",
      title: m(msg("Four panes is the limit")),
      description: m(msg("Close a pane to open another.")),
    }),
  );
  return true;
}

/** Splits the focused pane and starts a new chat there, in the focused thread's project. */
export function splitWithNewChat(dir: SplitDirection): void {
  const appRouter = router;
  if (appRouter === null || refuseSplit()) return;
  const target = readRouteTarget();
  const projectRef = (() => {
    if (target?.kind === "server") {
      const shell = readThreadShell(target.threadRef);
      return shell?.projectId ? scopeProjectRef(shell.environmentId, shell.projectId) : null;
    }
    if (target?.kind === "draft") {
      const draft = useComposerDraftStore.getState().getDraftSession(target.draftId);
      return draft ? scopeProjectRef(draft.environmentId, draft.projectId) : null;
    }
    return null;
  })();
  requestSplit(dir);
  if (projectRef === null) {
    openCommandPalette({ open: "new-thread-in" });
    return;
  }
  const before = target === null ? null : paneTabKey(target);
  void createNewThreadHandler(appRouter)(projectRef).then(() => {
    const after = readRouteTarget();
    if (after !== null && paneTabKey(after) !== before) return;
    // A project keeps one empty draft: already on it, there is no new chat to open.
    cancelSplit();
    toastManager.add(
      stackedThreadToast({
        type: "info",
        title: m(msg("This chat is already new")),
        description: m(msg("Send a message here first, or open another thread in a split.")),
      }),
    );
  });
}

/** Opens a thread in a new pane beside the focused one, or focuses the pane that has it. */
export function openThreadInSplit(threadRef: ScopedThreadRef, dir: SplitDirection = "row"): void {
  if (router === null) return;
  const existing = findTab(readLayout(), scopedThreadKey(threadRef));
  if (existing === null) {
    if (refuseSplit()) return;
    requestSplit(dir);
  }
  void router.navigate({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
}

/**
 * With panes on screen, a side chat or subagent opens as a tab next to the thread it came from
 * instead of in that thread's right panel. Adds the tab without moving the route; returns
 * whether it did, so the caller navigates to the side thread itself.
 */
export function placeSideThreadTab(
  parentRef: ScopedThreadRef,
  threadRef: ScopedThreadRef,
): boolean {
  const layout = readLayout();
  if (router === null || listPanes(layout.root).length < 2) return false;
  const parent = findTab(layout, scopedThreadKey(parentRef));
  const tab: PaneTab = { kind: "server", threadRef };
  if (findTab(layout, paneTabKey(tab)) === null) {
    commitLayout(insertTab(layout, parent?.paneId ?? layout.focusedPaneId, tab));
  }
  return true;
}

/** `placeSideThreadTab`, then shows it. */
export function openSideThreadAsPaneTab(
  parentRef: ScopedThreadRef,
  threadRef: ScopedThreadRef,
): boolean {
  if (!placeSideThreadTab(parentRef, threadRef)) return false;
  void navigateToTab({ kind: "server", threadRef }, false);
  return true;
}

/** Shows only the focused pane, or every pane again. Zoom follows focus to another pane. */
export function toggleZoom(paneId?: string): boolean {
  const layout = readLayout();
  if (listPanes(layout.root).length < 2) return false;
  if (paneId !== undefined && paneId !== layout.focusedPaneId) {
    setZoomed(true);
    focusPaneById(paneId);
    return true;
  }
  setZoomed(!useThreadPanesStore.getState().zoomed);
  return true;
}

function focusPaneInDirection(direction: PaneDirection): boolean {
  const layout = readLayout();
  const next = neighborPane(layout.root, layout.focusedPaneId, direction);
  if (next === null) return false;
  focusPaneById(next);
  return true;
}

function cycleTab(delta: 1 | -1): boolean {
  const pane = focusedPane(readLayout());
  if (pane.tabs.length < 2) return false;
  activatePaneTab(pane.id, (pane.active + delta + pane.tabs.length) % pane.tabs.length);
  return true;
}

/**
 * Goes to the next thread that wants the user: blocked ones (approval, question) before finished
 * ones, panes first in reading order after the focused one, then blocked threads not on screen.
 */
export function jumpToAttention(): void {
  const layout = readLayout();
  const { seenAtByKey } = useThreadPanesStore.getState();
  const panes = listPanes(layout.root);
  const start = panes.findIndex((pane) => pane.id === layout.focusedPaneId);
  const ordered = [...panes.slice(start + 1), ...panes.slice(0, start + 1)];
  const routeKey = readRouteTarget();
  const candidates: Array<{ tab: PaneTab; rank: number }> = [];
  for (const pane of ordered) {
    for (const tab of pane.tabs) {
      if (
        tab.kind !== "server" ||
        (routeKey !== null && paneTabKey(routeKey) === paneTabKey(tab))
      ) {
        continue;
      }
      const attention = resolvePaneAttention(
        readThreadShell(tab.threadRef),
        seenAtByKey[paneTabKey(tab)],
        false,
      );
      if (attention !== null) candidates.push({ tab, rank: paneAttentionRank(attention) });
    }
  }
  for (const shell of readThreadShells()) {
    const tab: PaneTab = {
      kind: "server",
      threadRef: { environmentId: shell.environmentId, threadId: shell.id },
    };
    const key = paneTabKey(tab);
    if (findTab(layout, key) !== null || shell.archivedAt != null || shell.deletedAt != null) {
      continue;
    }
    const attention = resolvePaneAttention(shell, undefined, false);
    if (attention === "approval" || attention === "input") candidates.push({ tab, rank: 2 });
  }
  const best = candidates.reduce<{ tab: PaneTab; rank: number } | null>(
    (picked, candidate) => (picked === null || candidate.rank > picked.rank ? candidate : picked),
    null,
  );
  if (best === null) {
    toastManager.add(
      stackedThreadToast({ type: "info", title: m(msg("Nothing needs you right now")) }),
    );
    return;
  }
  void navigateToTab(best.tab, findTab(layout, paneTabKey(best.tab)) !== null);
}

/**
 * Applies a pane intent an agent sent through the server (the `t3_panes` MCP tool). Thread ids
 * belong to `environmentId`, the server the intent came from.
 */
export function applyPaneIntent(environmentId: EnvironmentId, intent: PaneIntent): void {
  if (intent._tag === "jumpToAttention") {
    jumpToAttention();
    return;
  }
  if (intent._tag === "zoom") {
    if (intent.on !== useThreadPanesStore.getState().zoomed) toggleZoom();
    return;
  }
  const threadRef = scopeThreadRef(environmentId, intent.threadId);
  const tab: PaneTab = { kind: "server", threadRef };
  const key = paneTabKey(tab);
  if (intent._tag === "close") {
    closePaneTabByKey(key);
    return;
  }
  if (intent._tag === "open" && intent.split !== undefined) {
    openThreadInSplit(threadRef, intent.split === "right" ? "row" : "column");
    return;
  }
  // Focusing a thread that is not on screen opens it, like clicking it in the sidebar.
  void navigateToTab(tab, findTab(readLayout(), key) !== null);
}

export const PANE_COMMANDS = [
  "pane.splitRight",
  "pane.splitDown",
  "pane.toggleZoom",
  "pane.focusLeft",
  "pane.focusRight",
  "pane.focusUp",
  "pane.focusDown",
  "pane.nextTab",
  "pane.previousTab",
  "pane.closeTab",
  "pane.jumpToAttention",
] as const satisfies ReadonlyArray<KeybindingCommand>;

type PaneCommand = (typeof PANE_COMMANDS)[number];

/** Each returns false when it had nothing to do, so its key reaches whatever else wants it. */
const PANE_COMMAND_ACTIONS: Record<PaneCommand, () => boolean> = {
  "pane.splitRight": () => {
    splitWithNewChat("row");
    return true;
  },
  "pane.splitDown": () => {
    splitWithNewChat("column");
    return true;
  },
  "pane.toggleZoom": () => toggleZoom(),
  "pane.focusLeft": () => focusPaneInDirection("left"),
  "pane.focusRight": () => focusPaneInDirection("right"),
  "pane.focusUp": () => focusPaneInDirection("up"),
  "pane.focusDown": () => focusPaneInDirection("down"),
  "pane.nextTab": () => cycleTab(1),
  "pane.previousTab": () => cycleTab(-1),
  "pane.closeTab": closeFocusedTab,
  "pane.jumpToAttention": () => {
    jumpToAttention();
    return true;
  },
};

export function runPaneCommand(command: PaneCommand): boolean {
  return PANE_COMMAND_ACTIONS[command]();
}

/** Pane commands, live while a chat route shows and no modal page covers it. */
export function installPaneCommands(appRouter: AnyRouter, messages: M = mSource): () => void {
  router = appRouter;
  m = messages;
  const handler =
    (command: PaneCommand): CommandHandler =>
    (event) => {
      if (!event.repeat && !runPaneCommand(command)) return false;
      event.preventDefault();
      event.stopPropagation();
    };
  const unregister = registerCommands(
    Object.fromEntries(PANE_COMMANDS.map((command) => [command, handler(command)])),
    {
      // Capture, so the keys work from the composer and the terminal before they consume them.
      capture: true,
      when: () =>
        appRouter.state.matches.some((match) => match.routeId === "/_chat") &&
        !appRouter.state.matches.some((match) => isAppModalPage(match.pathname)) &&
        !isCommandPaletteOpen(),
    },
  );
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Tab") lastTabKeyAt = performance.now();
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => {
    unregister();
    window.removeEventListener("keydown", onKeyDown, true);
    if (router === appRouter) router = null;
  };
}
