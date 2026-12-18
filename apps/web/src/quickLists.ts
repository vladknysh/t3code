import {
  MAX_QUICK_LIST_ID_LENGTH,
  type QuickList,
  type QuickListId,
  type QuickListItem,
} from "@t3tools/contracts";

import type { CommandPaletteActionItem } from "./components/CommandPalette.logic";

/** Palette view and group ids for quick lists; the palette matches on these prefixes. */
export const QUICK_LISTS_VIEW = "quick-lists";
export const QUICK_LIST_VIEW_PREFIX = "quick-list:";
export const QUICK_LIST_ADD_VIEW_PREFIX = "quick-list-add:";

/** A free slug id for a new list titled `title`, such as `review` or `review-2`. */
export function nextQuickListId(title: string, taken: ReadonlyArray<QuickList>): QuickListId {
  const base =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, MAX_QUICK_LIST_ID_LENGTH - 3)
      .replace(/-+$/g, "") || "list";
  const ids = new Set(taken.map((list) => list.id));
  if (!ids.has(base)) return base;
  let suffix = 2;
  while (ids.has(`${base}-${suffix}`)) suffix += 1;
  return `${base}-${suffix}`;
}

/** The plain-text title of a palette row, for storing next to an action item. */
export function paletteItemTitle(item: CommandPaletteActionItem): string {
  if (item.searchTitle) return item.searchTitle;
  if (typeof item.title === "string") return item.title;
  return item.value.replace(/^action:/, "");
}

/**
 * The quick list item that reruns a palette row: its keybinding command when it has one, so the
 * item also works from a shortcut-only window, else the row's palette action id.
 */
export function quickListItemForPaletteItem(item: CommandPaletteActionItem): QuickListItem | null {
  // A Space row's shortcut is its position (spaces.jump.N); keep the Space itself, so a later
  // reorder doesn't send the row to another Space.
  if (item.shortcutCommand && !item.value.startsWith("action:space:")) {
    return { kind: "command", command: item.shortcutCommand };
  }
  if (!item.value.startsWith("action:")) return null;
  return {
    kind: "action",
    action: item.value.slice("action:".length),
    title: paletteItemTitle(item),
  };
}

/** Replaces the list with the same id, or appends it. */
export function upsertQuickList(
  lists: ReadonlyArray<QuickList>,
  next: QuickList,
): ReadonlyArray<QuickList> {
  return lists.some((list) => list.id === next.id)
    ? lists.map((list) => (list.id === next.id ? next : list))
    : [...lists, next];
}
