import { scopedThreadKey } from "@t3tools/client-runtime/environment";

import type { ThreadRouteTarget } from "../threadRoutes";

/**
 * Split panes in the main area, each showing one thread out of its own tabs.
 *
 * The route is the focused pane's active tab: navigating anywhere in the app lands in the focused
 * pane (or focuses the pane that already shows that thread), and focusing a pane navigates to its
 * tab. Everything here is pure; the store applies it.
 */
export type PaneTab = ThreadRouteTarget;
export type SplitDirection = "row" | "column";
export type PaneDirection = "left" | "right" | "up" | "down";

export interface PaneLeaf {
  readonly kind: "pane";
  readonly id: string;
  readonly tabs: ReadonlyArray<PaneTab>;
  readonly active: number;
}

export interface PaneSplit {
  readonly kind: "split";
  /** `row` puts `first` left of `second`; `column` puts it above. */
  readonly dir: SplitDirection;
  /** The share of the split that `first` takes. */
  readonly ratio: number;
  readonly first: PaneNode;
  readonly second: PaneNode;
}

export type PaneNode = PaneLeaf | PaneSplit;

export interface PaneLayout {
  readonly root: PaneNode;
  readonly focusedPaneId: string;
}

/** A branch of the tree, from the root: which child of each split to take. */
export type SplitPath = ReadonlyArray<"first" | "second">;

export interface PaneRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export const MAX_PANES = 4;
const MIN_SPLIT_RATIO = 0.15;
const MAX_SPLIT_RATIO = 0.85;

export function paneTabKey(tab: PaneTab): string {
  return tab.kind === "server" ? scopedThreadKey(tab.threadRef) : `draft:${tab.draftId}`;
}

export function createPaneLayout(id: string): PaneLayout {
  return { root: { kind: "pane", id, tabs: [], active: 0 }, focusedPaneId: id };
}

export function listPanes(node: PaneNode): ReadonlyArray<PaneLeaf> {
  return node.kind === "pane" ? [node] : [...listPanes(node.first), ...listPanes(node.second)];
}

export function findPane(layout: PaneLayout, paneId: string): PaneLeaf | null {
  return listPanes(layout.root).find((pane) => pane.id === paneId) ?? null;
}

export function focusedPane(layout: PaneLayout): PaneLeaf {
  // The store never keeps a focus on a pane that is gone; the first pane is the safe fallback.
  return findPane(layout, layout.focusedPaneId) ?? listPanes(layout.root)[0]!;
}

export function activeTab(pane: PaneLeaf): PaneTab | null {
  return pane.tabs[pane.active] ?? null;
}

export function findTab(
  layout: PaneLayout,
  key: string,
): { readonly paneId: string; readonly index: number } | null {
  for (const pane of listPanes(layout.root)) {
    const index = pane.tabs.findIndex((tab) => paneTabKey(tab) === key);
    if (index !== -1) return { paneId: pane.id, index };
  }
  return null;
}

/** More than one thing to show: the grid, not the plain thread view. */
export function isMultiPaneLayout(layout: PaneLayout): boolean {
  const panes = listPanes(layout.root);
  return panes.length > 1 || (panes[0]?.tabs.length ?? 0) > 1;
}

function mapPane(node: PaneNode, paneId: string, map: (pane: PaneLeaf) => PaneNode): PaneNode {
  if (node.kind === "pane") return node.id === paneId ? map(node) : node;
  const first = mapPane(node.first, paneId, map);
  const second = mapPane(node.second, paneId, map);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

function withPane(
  layout: PaneLayout,
  paneId: string,
  map: (pane: PaneLeaf) => PaneNode,
): PaneLayout {
  const root = mapPane(layout.root, paneId, map);
  return root === layout.root ? layout : { ...layout, root };
}

function focusPane(layout: PaneLayout, paneId: string): PaneLayout {
  if (layout.focusedPaneId === paneId || findPane(layout, paneId) === null) return layout;
  return { ...layout, focusedPaneId: paneId };
}

function setActiveTab(layout: PaneLayout, paneId: string, index: number): PaneLayout {
  return withPane(layout, paneId, (pane) =>
    pane.active === index || index < 0 || index >= pane.tabs.length
      ? pane
      : { ...pane, active: index },
  );
}

/**
 * Puts the route's thread on screen. A thread already in a pane focuses that pane and tab, so one
 * thread is never shown twice. Otherwise it opens in a new split when one was asked for, or
 * replaces the focused pane's active tab, the way navigating replaces the single thread view.
 */
export function applyRouteTarget(
  layout: PaneLayout,
  target: PaneTab,
  split: { readonly dir: SplitDirection; readonly newPaneId: string } | null = null,
): PaneLayout {
  const existing = findTab(layout, paneTabKey(target));
  if (existing !== null) {
    return setActiveTab(focusPane(layout, existing.paneId), existing.paneId, existing.index);
  }
  const focused = focusedPane(layout);
  if (split !== null && focused.tabs.length > 0) {
    const next = splitPane(layout, focused.id, split.dir, target, split.newPaneId);
    if (next !== layout) return next;
  }
  return withPane({ ...layout, focusedPaneId: focused.id }, focused.id, (pane) => {
    if (pane.tabs.length === 0) return { ...pane, tabs: [target], active: 0 };
    const tabs = pane.tabs.slice();
    tabs[pane.active] = target;
    return { ...pane, tabs };
  });
}

/** Opens `tab` in a new pane beside `paneId` and focuses it. Refused past MAX_PANES. */
function splitPane(
  layout: PaneLayout,
  paneId: string,
  dir: SplitDirection,
  tab: PaneTab,
  newPaneId: string,
): PaneLayout {
  if (listPanes(layout.root).length >= MAX_PANES || findPane(layout, paneId) === null) {
    return layout;
  }
  const added: PaneLeaf = { kind: "pane", id: newPaneId, tabs: [tab], active: 0 };
  const root = mapPane(layout.root, paneId, (pane) => ({
    kind: "split",
    dir,
    ratio: 0.5,
    first: pane,
    second: added,
  }));
  return { root: balance(root), focusedPaneId: newPaneId };
}

/** How many panes sit side by side along `dir` inside `node`. */
function span(node: PaneNode, dir: SplitDirection): number {
  if (node.kind === "pane") return 1;
  return node.dir === dir
    ? span(node.first, dir) + span(node.second, dir)
    : Math.max(span(node.first, dir), span(node.second, dir));
}

/** Evens out the splits, so a third pane in a row gets a third of the width, not a quarter. */
function balance(node: PaneNode): PaneNode {
  if (node.kind === "pane") return node;
  const first = balance(node.first);
  const second = balance(node.second);
  const ratio = span(first, node.dir) / (span(first, node.dir) + span(second, node.dir));
  return { ...node, ratio, first, second };
}

/** Adds `tab` right after the active tab of `paneId` and makes it active. */
export function insertTab(layout: PaneLayout, paneId: string, tab: PaneTab): PaneLayout {
  if (findTab(layout, paneTabKey(tab)) !== null) return layout;
  return withPane(layout, paneId, (pane) => {
    const at = pane.tabs.length === 0 ? 0 : pane.active + 1;
    const tabs = [...pane.tabs.slice(0, at), tab, ...pane.tabs.slice(at)];
    return { ...pane, tabs, active: at };
  });
}

/** Swaps one tab for another in place, as when a draft becomes its server thread. */
export function replaceTab(layout: PaneLayout, key: string, next: PaneTab): PaneLayout {
  const found = findTab(layout, key);
  if (found === null) return layout;
  // The new thread is already open elsewhere: drop the old tab instead of showing it twice.
  if (findTab(layout, paneTabKey(next)) !== null)
    return closeTab(layout, found.paneId, found.index);
  return withPane(layout, found.paneId, (pane) => {
    const tabs = pane.tabs.slice();
    tabs[found.index] = next;
    return { ...pane, tabs };
  });
}

function removeLeaf(node: PaneNode, paneId: string): PaneNode | null {
  if (node.kind === "pane") return node.id === paneId ? null : node;
  const first = removeLeaf(node.first, paneId);
  const second = removeLeaf(node.second, paneId);
  if (first === null) return second;
  if (second === null) return first;
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

/** The pane that takes focus when `paneId` goes: the nearest one in its own split. */
function successorPane(layout: PaneLayout, paneId: string): string | null {
  const walk = (node: PaneNode): string | null | undefined => {
    if (node.kind === "pane") return undefined;
    for (const [side, other] of [
      [node.first, node.second],
      [node.second, node.first],
    ] as const) {
      if (side.kind === "pane" && side.id === paneId) {
        return listPanes(other)[0]?.id ?? null;
      }
    }
    return walk(node.first) ?? walk(node.second);
  };
  return walk(layout.root) ?? null;
}

/** Closes a whole pane. The last pane stays, emptied. */
export function closePane(layout: PaneLayout, paneId: string): PaneLayout {
  if (findPane(layout, paneId) === null) return layout;
  const root = removeLeaf(layout.root, paneId);
  if (root === null) return withPane(layout, paneId, (pane) => ({ ...pane, tabs: [], active: 0 }));
  const focusedPaneId =
    layout.focusedPaneId === paneId
      ? (successorPane(layout, paneId) ?? listPanes(root)[0]!.id)
      : layout.focusedPaneId;
  return { root, focusedPaneId };
}

/** Closes one tab; a pane left without tabs closes too, unless it is the last one. */
export function closeTab(layout: PaneLayout, paneId: string, index: number): PaneLayout {
  const pane = findPane(layout, paneId);
  if (pane === null || index < 0 || index >= pane.tabs.length) return layout;
  if (pane.tabs.length === 1) return closePane(layout, paneId);
  const tabs = pane.tabs.filter((_, at) => at !== index);
  const active =
    index < pane.active || pane.active >= tabs.length ? Math.max(0, pane.active - 1) : pane.active;
  return withPane(layout, paneId, () => ({ ...pane, tabs, active }));
}

export function removeTabByKey(layout: PaneLayout, key: string): PaneLayout {
  const found = findTab(layout, key);
  return found === null ? layout : closeTab(layout, found.paneId, found.index);
}

export function setSplitRatio(layout: PaneLayout, path: SplitPath, ratio: number): PaneLayout {
  const clamped = Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, ratio));
  const update = (node: PaneNode, depth: number): PaneNode => {
    if (node.kind === "pane") return node;
    if (depth === path.length) return node.ratio === clamped ? node : { ...node, ratio: clamped };
    const side = path[depth]!;
    const child = update(node[side], depth + 1);
    return child === node[side] ? node : { ...node, [side]: child };
  };
  const root = update(layout.root, 0);
  return root === layout.root ? layout : { ...layout, root };
}

/** Each pane's box as fractions of the grid, in tree order. */
export function paneRects(root: PaneNode): ReadonlyArray<{ id: string; rect: PaneRect }> {
  const out: Array<{ id: string; rect: PaneRect }> = [];
  const walk = (node: PaneNode, rect: PaneRect) => {
    if (node.kind === "pane") {
      out.push({ id: node.id, rect });
      return;
    }
    const [first, second] = splitRect(rect, node.dir, node.ratio);
    walk(node.first, first);
    walk(node.second, second);
  };
  walk(root, { x: 0, y: 0, w: 1, h: 1 });
  return out;
}

/** Every split's box, so the grid can draw a drag handle on its seam. */
export function splitRects(
  root: PaneNode,
): ReadonlyArray<{ path: SplitPath; dir: SplitDirection; ratio: number; rect: PaneRect }> {
  const out: Array<{ path: SplitPath; dir: SplitDirection; ratio: number; rect: PaneRect }> = [];
  const walk = (node: PaneNode, rect: PaneRect, path: SplitPath) => {
    if (node.kind === "pane") return;
    out.push({ path, dir: node.dir, ratio: node.ratio, rect });
    const [first, second] = splitRect(rect, node.dir, node.ratio);
    walk(node.first, first, [...path, "first"]);
    walk(node.second, second, [...path, "second"]);
  };
  walk(root, { x: 0, y: 0, w: 1, h: 1 }, []);
  return out;
}

function splitRect(rect: PaneRect, dir: SplitDirection, ratio: number): [PaneRect, PaneRect] {
  return dir === "row"
    ? [
        { ...rect, w: rect.w * ratio },
        { ...rect, x: rect.x + rect.w * ratio, w: rect.w * (1 - ratio) },
      ]
    : [
        { ...rect, h: rect.h * ratio },
        { ...rect, y: rect.y + rect.h * ratio, h: rect.h * (1 - ratio) },
      ];
}

const EPSILON = 1e-6;

/** The pane on `direction`'s side of `paneId`, nearest first, then the one sharing most edge. */
export function neighborPane(
  root: PaneNode,
  paneId: string,
  direction: PaneDirection,
): string | null {
  const rects = paneRects(root);
  const from = rects.find((entry) => entry.id === paneId)?.rect;
  if (!from) return null;
  const horizontal = direction === "left" || direction === "right";
  let best: { id: string; gap: number; overlap: number } | null = null;
  for (const { id, rect } of rects) {
    if (id === paneId) continue;
    const gap =
      direction === "left"
        ? from.x - (rect.x + rect.w)
        : direction === "right"
          ? rect.x - (from.x + from.w)
          : direction === "up"
            ? from.y - (rect.y + rect.h)
            : rect.y - (from.y + from.h);
    if (gap < -EPSILON) continue;
    const overlap = horizontal
      ? Math.min(from.y + from.h, rect.y + rect.h) - Math.max(from.y, rect.y)
      : Math.min(from.x + from.w, rect.x + rect.w) - Math.max(from.x, rect.x);
    if (overlap <= EPSILON) continue;
    if (
      best === null ||
      gap < best.gap - EPSILON ||
      (Math.abs(gap - best.gap) <= EPSILON && overlap > best.overlap)
    ) {
      best = { id, gap, overlap };
    }
  }
  return best?.id ?? null;
}
