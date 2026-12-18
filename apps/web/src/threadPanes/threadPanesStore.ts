import { ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { createMemoryStorage, resolveStorage } from "../lib/storage";
import type { DraftId } from "../composerDraftStore";
import { useUiStateStore } from "../uiStateStore";
import {
  activeTab,
  applyRouteTarget,
  closePane,
  createPaneLayout,
  findTab,
  MAX_PANES,
  focusedPane,
  listPanes,
  paneTabKey,
  type PaneLayout,
  type PaneNode,
  type PaneTab,
  type SplitDirection,
} from "./paneLayout";

// A split asked for by a command opens with the next route only if that route comes soon; a
// cancelled project picker must not split the next sidebar click minutes later.
const PENDING_SPLIT_TTL_MS = 10_000;

let paneIdCounter = 0;
function newPaneId(): string {
  paneIdCounter += 1;
  return `pane-${Date.now().toString(36)}-${paneIdCounter}`;
}

interface ThreadPanesState {
  readonly layout: PaneLayout;
  /** Only the focused pane shows, full size. Not persisted: a restart shows every pane. */
  readonly zoomed: boolean;
  /** A split a command asked for; the next route opens in it. Its pane id is fixed up front so
   * every render that derives the layout from the route agrees on it. */
  readonly pendingSplit: { readonly dir: SplitDirection; readonly newPaneId: string } | null;
  /**
   * When each thread was last looked at in a focused pane, in ms. A run that finishes later in a
   * pane without focus rings it. In memory only: a reload must not ring every pane.
   */
  readonly seenAtByKey: Readonly<Record<string, number>>;
  /**
   * Each sidebar Space's own panes, like a cmux workspace: switching Space swaps `layout` for the
   * target's saved layout, and switching back restores it. Keyed by Space view ("inbox", "all" or
   * a Space id). The on-screen layout lives in `layout`, not here.
   */
  readonly layoutsBySpace: Readonly<Record<string, PaneLayout>>;
  /** The Space `layout` belongs to. "all" (Spaces ignored, or a project filter) owns no panes. */
  readonly layoutView: string | null;
  /** The tab the latest route put on screen when it was new here, and the layout before it. */
  readonly routeChange: { readonly key: string; readonly before: PaneLayout } | null;
}

const isThreadRef = Schema.is(ScopedThreadRef);

function isPaneTab(value: unknown): value is PaneTab {
  const tab = value as { kind?: unknown; threadRef?: unknown; draftId?: unknown } | null;
  if (tab?.kind === "server") return isThreadRef(tab.threadRef);
  return tab?.kind === "draft" && typeof tab.draftId === "string" && tab.draftId.length > 0;
}

function decodeNode(value: unknown, depth = 0): PaneNode | null {
  const node = value as Record<string, unknown> | null;
  if (node === null || typeof node !== "object" || depth > 8) return null;
  if (node.kind === "pane") {
    if (typeof node.id !== "string" || !Array.isArray(node.tabs)) return null;
    const tabs = node.tabs.filter(isPaneTab);
    const active = typeof node.active === "number" ? node.active : 0;
    return {
      kind: "pane",
      id: node.id,
      tabs: tabs.map((tab) =>
        tab.kind === "server"
          ? { kind: "server", threadRef: tab.threadRef }
          : { kind: "draft", draftId: tab.draftId as DraftId },
      ),
      active: Math.min(Math.max(0, Math.trunc(active)), Math.max(0, tabs.length - 1)),
    };
  }
  if (node.kind !== "split" || (node.dir !== "row" && node.dir !== "column")) return null;
  const first = decodeNode(node.first, depth + 1);
  const second = decodeNode(node.second, depth + 1);
  if (first === null || second === null) return first ?? second;
  const ratio = typeof node.ratio === "number" && Number.isFinite(node.ratio) ? node.ratio : 0.5;
  return {
    kind: "split",
    dir: node.dir,
    ratio: Math.min(0.85, Math.max(0.15, ratio)),
    first,
    second,
  };
}

/** A saved layout, or a fresh single pane when it is missing, broken, or names a pane twice. */
function decodeLayout(value: unknown): PaneLayout {
  const saved = value as { root?: unknown; focusedPaneId?: unknown } | null;
  const root = decodeNode(saved?.root);
  if (root === null) return createPaneLayout(newPaneId());
  const panes = listPanes(root);
  const ids = new Set(panes.map((pane) => pane.id));
  const keys = panes.flatMap((pane) => pane.tabs.map(paneTabKey));
  if (panes.length > MAX_PANES || ids.size !== panes.length || new Set(keys).size !== keys.length) {
    return createPaneLayout(newPaneId());
  }
  const focusedPaneId =
    typeof saved?.focusedPaneId === "string" && ids.has(saved.focusedPaneId)
      ? saved.focusedPaneId
      : panes[0]!.id;
  // Only a lone pane may be empty; an empty one in a split has nothing to show or focus.
  let layout: PaneLayout = { root, focusedPaneId };
  for (const pane of panes) {
    if (pane.tabs.length === 0 && listPanes(layout.root).length > 1) {
      layout = closePane(layout, pane.id);
    }
  }
  return layout;
}

export const useThreadPanesStore = create<ThreadPanesState>()(
  persist(
    (): ThreadPanesState => ({
      layout: createPaneLayout(newPaneId()),
      zoomed: false,
      pendingSplit: null,
      seenAtByKey: {},
      layoutsBySpace: {},
      layoutView: null,
      routeChange: null,
    }),
    {
      name: "t3code:thread-panes:v1",
      storage: createJSONStorage(() => {
        try {
          return resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined);
        } catch {
          return createMemoryStorage();
        }
      }),
      version: 1,
      partialize: ({ layout, layoutsBySpace, layoutView }) => ({
        layout,
        layoutsBySpace,
        layoutView,
      }),
      merge: (persisted, current) => {
        const saved = persisted as {
          layout?: unknown;
          layoutsBySpace?: unknown;
          layoutView?: unknown;
        } | null;
        const bySpace =
          saved?.layoutsBySpace !== null && typeof saved?.layoutsBySpace === "object"
            ? (saved.layoutsBySpace as Record<string, unknown>)
            : {};
        return {
          ...current,
          layout: decodeLayout(saved?.layout),
          layoutView: typeof saved?.layoutView === "string" ? saved.layoutView : null,
          layoutsBySpace: Object.fromEntries(
            Object.entries(bySpace).map(([view, layout]) => [view, decodeLayout(layout)]),
          ),
        };
      },
    },
  ),
);

function readLayout(): PaneLayout {
  return useThreadPanesStore.getState().layout;
}

/** The focused pane's thread key, for marking it seen when focus leaves or arrives. */
function focusedTabKey(layout: PaneLayout): string | null {
  const tab = activeTab(focusedPane(layout));
  return tab === null ? null : paneTabKey(tab);
}

/**
 * Replaces the layout. Focus moving between threads stamps both as seen, so a run that ends while
 * a thread sits in a pane without focus can ring it.
 */
export function commitLayout(next: PaneLayout, patch: Partial<ThreadPanesState> = {}): void {
  const state = useThreadPanesStore.getState();
  const previous = state.layout;
  const before = focusedTabKey(previous);
  const after = focusedTabKey(next);
  let seenAtByKey = state.seenAtByKey;
  const now = Date.now();
  const stamp = (key: string | null) => {
    if (key === null) return;
    if (seenAtByKey === state.seenAtByKey) seenAtByKey = { ...seenAtByKey };
    (seenAtByKey as Record<string, number>)[key] = now;
  };
  if (before !== after) {
    stamp(before);
    stamp(after);
  }
  // A thread that just arrived in a pane counts as seen from now.
  for (const pane of listPanes(next.root)) {
    for (const tab of pane.tabs) {
      const key = paneTabKey(tab);
      if (seenAtByKey[key] === undefined) stamp(key);
    }
  }
  // Zoom means nothing with one pane left, and must not come back on the next split.
  const zoomed = state.zoomed && listPanes(next.root).length > 1;
  if (
    next === previous &&
    seenAtByKey === state.seenAtByKey &&
    zoomed === state.zoomed &&
    patch.pendingSplit === undefined
  ) {
    return;
  }
  useThreadPanesStore.setState({ ...patch, layout: next, seenAtByKey, zoomed });
}

/** The layout with `target` on screen, opening the split a command asked for. Pure. */
export function deriveRouteLayout(
  state: Pick<ThreadPanesState, "layout" | "pendingSplit">,
  target: PaneTab,
): PaneLayout {
  return applyRouteTarget(state.layout, target, state.pendingSplit);
}

export function syncRouteTarget(target: PaneTab): void {
  const state = useThreadPanesStore.getState();
  const key = paneTabKey(target);
  const isNew = findTab(state.layout, key) === null;
  // Focusing a tab already here ends what the last new route brought in.
  if (!isNew && state.routeChange !== null) useThreadPanesStore.setState({ routeChange: null });
  const next = deriveRouteLayout(state, target);
  commitLayout(next, {
    ...(state.pendingSplit === null ? {} : { pendingSplit: null }),
    ...(isNew && next !== state.layout ? { routeChange: { key, before: state.layout } } : {}),
  });
}

/**
 * Whether `key` was already open in this Space's panes before the current route. Focusing a pane
 * shows a thread that lives here even when the sidebar files it under another Space, so it must
 * not switch Space; a thread the route just brought in may.
 */
export function isOpenInSpacePanes(key: string): boolean {
  const state = useThreadPanesStore.getState();
  return findTab(state.layout, key) !== null && state.routeChange?.key !== key;
}

// Set by the sidebar right before it switches Space to follow the route to `key`.
let followingRouteKey: string | null = null;

/** Marks the next Space switch as following the route to `key` (a palette pick, a link). */
export function markSpaceSwitchFollowsRoute(key: string): void {
  followingRouteKey = key;
}

/**
 * Saves the on-screen panes under their Space and puts `to`'s saved panes on screen. "all" keeps
 * the panes as they are. When the switch follows the route to a thread that lives in `to`, that
 * thread opens in `to`'s panes and the old Space keeps the panes it had before the route arrived.
 */
function swapSpaceLayout(previousView: string, to: string): void {
  const state = useThreadPanesStore.getState();
  const followKey = followingRouteKey;
  followingRouteKey = null;
  const from = state.layoutView ?? (previousView === "all" ? null : previousView);
  if (to === "all" || from === to) {
    if (state.layoutView === null && to !== "all") useThreadPanesStore.setState({ layoutView: to });
    return;
  }
  const routeArrived = followKey !== null && state.routeChange?.key === followKey;
  const outgoing = routeArrived ? state.routeChange!.before : state.layout;
  const routeTab = routeArrived ? activeTab(focusedPane(state.layout)) : null;
  const { [to]: saved, ...rest } = state.layoutsBySpace;
  const base = saved ?? createPaneLayout(newPaneId());
  const incoming = routeTab === null ? base : applyRouteTarget(base, routeTab);
  commitLayout(incoming, {
    layoutsBySpace: from === null ? rest : { ...rest, [from]: outgoing },
    layoutView: to,
    routeChange: null,
    pendingSplit: null,
  });
}

// Every view change swaps the panes, whoever asked for it: a click, a shortcut, an agent's
// t3_space_switch or the sidebar following a thread opened elsewhere.
useUiStateStore.subscribe((state, previous) => {
  if (state.sidebarSpaceView !== previous.sidebarSpaceView) {
    swapSpaceLayout(previous.sidebarSpaceView, state.sidebarSpaceView);
  }
});

let pendingSplitTimer: ReturnType<typeof setTimeout> | null = null;

export function requestSplit(dir: SplitDirection): void {
  if (pendingSplitTimer !== null) clearTimeout(pendingSplitTimer);
  const pendingSplit = { dir, newPaneId: newPaneId() };
  useThreadPanesStore.setState({ pendingSplit });
  pendingSplitTimer = setTimeout(() => {
    pendingSplitTimer = null;
    if (useThreadPanesStore.getState().pendingSplit === pendingSplit) {
      useThreadPanesStore.setState({ pendingSplit: null });
    }
  }, PENDING_SPLIT_TTL_MS);
}

export function cancelSplit(): void {
  if (pendingSplitTimer !== null) clearTimeout(pendingSplitTimer);
  pendingSplitTimer = null;
  useThreadPanesStore.setState({ pendingSplit: null });
}

export function setZoomed(zoomed: boolean): void {
  useThreadPanesStore.setState({ zoomed });
}

export { readLayout };
