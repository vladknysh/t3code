import { type QuickList, type QuickListItem, quickListOpenCommand } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  KeyboardIcon,
  ListPlusIcon,
  MessageSquareTextIcon,
  Settings2Icon,
  ZapIcon,
} from "lucide-react";
import { useGT, useMessages } from "gt-react";

import { useComposerHandleContext } from "../composerHandleContext";
import { useQuickLists } from "../hooks/useQuickLists";
import {
  paletteItemTitle,
  QUICK_LIST_ADD_VIEW_PREFIX,
  QUICK_LIST_VIEW_PREFIX,
  QUICK_LISTS_VIEW,
  quickListItemForPaletteItem,
} from "../quickLists";
import { runMainWindowCommand } from "../shortcuts/dispatcher";
import {
  ADDON_ICON_CLASS,
  type CommandPaletteActionItem,
  type CommandPaletteGroup,
  type CommandPaletteSubmenuItem,
  enumerateCommandPaletteItems,
  ITEM_ICON_CLASS,
} from "./CommandPalette.logic";
import { commandLabel } from "./settings/KeybindingsSettings.logic";
import { toastManager } from "./ui/toast";

const MANAGE_QUICK_LISTS_VALUE = "action:manage-quick-lists";

const isQuickListValue = (value: string) =>
  value === MANAGE_QUICK_LISTS_VALUE ||
  value.startsWith(QUICK_LIST_VIEW_PREFIX) ||
  value.startsWith(QUICK_LIST_ADD_VIEW_PREFIX);

/** A submenu whose rows the palette builds while rendering, keyed by its first group's value. */
function lazySubmenu(
  item: Omit<CommandPaletteSubmenuItem, "kind" | "groups" | "addonIcon">,
): CommandPaletteSubmenuItem {
  return {
    ...item,
    kind: "submenu",
    addonIcon: <ZapIcon className={ADDON_ICON_CLASS} />,
    groups: [{ value: item.value, label: "", items: [] }],
  };
}

/**
 * Quick lists in the command palette: a root row per list (with its shortcut), the list's own
 * view with numbered rows (⌘1 to ⌘9 run them), and an "Add command" view that saves any other
 * palette action into the list. `groupsForView` takes the palette's root actions, which quick
 * list rows reuse so a row runs exactly what the palette would.
 */
export function useQuickListPaletteItems() {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const composerHandleRef = useComposerHandleContext();
  const quickLists = useQuickLists();

  const openSettings = (listId?: string) =>
    navigate({ to: "/settings/quick-lists", search: listId ? { list: listId } : {} });

  const listRow = (list: QuickList): CommandPaletteSubmenuItem =>
    lazySubmenu({
      value: `${QUICK_LIST_VIEW_PREFIX}${list.id}`,
      searchTerms: [
        list.title,
        "quick list",
        "menu",
        ...(list.description ? [list.description] : []),
      ],
      title: gt`Quick list: ${{ title: list.title }}`,
      searchTitle: list.title,
      ...(list.description ? { description: list.description } : {}),
      icon: <ZapIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: quickListOpenCommand(list.id),
    });

  const manageRow: CommandPaletteActionItem = {
    kind: "action",
    value: MANAGE_QUICK_LISTS_VALUE,
    searchTerms: ["quick lists", "menus", "custom", "manage", "new"],
    title: gt`Manage quick lists`,
    icon: <Settings2Icon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await openSettings();
    },
  };

  function rowFor(
    paletteActions: ReadonlyArray<CommandPaletteActionItem>,
    list: QuickList,
    item: QuickListItem,
    index: number,
  ): CommandPaletteActionItem {
    const value = `${QUICK_LIST_VIEW_PREFIX}${list.id}:${index}`;
    switch (item.kind) {
      case "command": {
        const paletteRow = paletteActions.find((row) => row.shortcutCommand === item.command);
        const title = paletteRow?.title ?? commandLabel(item.command, m);
        return {
          kind: "action",
          value,
          searchTerms: [paletteRow ? paletteItemTitle(paletteRow) : String(title), item.command],
          title,
          icon: paletteRow?.icon ?? <KeyboardIcon className={ITEM_ICON_CLASS} />,
          run: async () => {
            if (paletteRow) return paletteRow.run();
            // The dialog closes first, so the command sees the window it was opened over.
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (!runMainWindowCommand(item.command, new KeyboardEvent("keydown"))) {
              toastManager.add({ type: "info", title: gt`That command is not available here.` });
            }
          },
        };
      }
      case "action": {
        const paletteRow = paletteActions.find((row) => row.value === `action:${item.action}`);
        return {
          kind: "action",
          value,
          searchTerms: [item.title, item.action],
          title: paletteRow?.title ?? item.title,
          icon: paletteRow?.icon ?? <ZapIcon className={ITEM_ICON_CLASS} />,
          ...(paletteRow ? {} : { description: gt`Not available here`, disabled: true }),
          run: async () => {
            await paletteRow?.run();
          },
        };
      }
      case "prompt":
        return {
          kind: "action",
          value,
          searchTerms: [item.title, item.text],
          title: item.title,
          description: item.text,
          icon: <MessageSquareTextIcon className={ITEM_ICON_CLASS} />,
          run: async () => {
            const composer = composerHandleRef?.current;
            if (!composer?.insertTextAtEnd(item.text, { ensureLeadingBoundary: true })) {
              toastManager.add({ type: "info", title: gt`Open a thread to use this prompt.` });
            }
          },
        };
      case "separator":
        throw new Error("Separators are not rows.");
    }
  }

  /** The list's rows, split into groups at its separators, numbered for ⌘1 to ⌘9. */
  function listGroups(
    paletteActions: ReadonlyArray<CommandPaletteActionItem>,
    list: QuickList,
  ): CommandPaletteGroup[] {
    const sections: CommandPaletteActionItem[][] = [[]];
    list.items.forEach((item, index) => {
      if (item.kind === "separator") sections.push([]);
      else sections.at(-1)!.push(rowFor(paletteActions, list, item, index));
    });
    const numbered = new Map(
      enumerateCommandPaletteItems(sections.flat().filter((row) => !row.disabled)).map(
        (row) => [row.value, row] as const,
      ),
    );
    const groups: CommandPaletteGroup[] = sections
      .filter((rows) => rows.length > 0)
      .map((rows, index) => ({
        value: `${QUICK_LIST_VIEW_PREFIX}${list.id}#${index}`,
        label: index === 0 ? list.title : "",
        items: rows.map((row) => numbered.get(row.value) ?? row),
      }));
    groups.push({
      value: `${QUICK_LIST_VIEW_PREFIX}${list.id}#edit`,
      label: gt`Edit this list`,
      items: [
        lazySubmenu({
          value: `${QUICK_LIST_ADD_VIEW_PREFIX}${list.id}`,
          searchTerms: ["add", "command", "action"],
          title: gt`Add command…`,
          icon: <ListPlusIcon className={ITEM_ICON_CLASS} />,
        }),
        {
          kind: "action",
          value: `${QUICK_LIST_VIEW_PREFIX}${list.id}#settings`,
          searchTerms: ["edit", "settings", "prompt", "shortcut", "rename", "delete"],
          title: gt`Edit in Settings`,
          icon: <Settings2Icon className={ITEM_ICON_CLASS} />,
          run: async () => {
            await openSettings(list.id);
          },
        },
      ],
    });
    return groups;
  }

  /** Every palette action that is not already in the list, each saving itself into it. */
  function addCommandGroups(
    paletteActions: ReadonlyArray<CommandPaletteActionItem>,
    list: QuickList,
  ): CommandPaletteGroup[] {
    const inList = new Set(
      list.items.map((item) =>
        item.kind === "command" ? item.command : item.kind === "action" ? item.action : null,
      ),
    );
    const items = paletteActions.flatMap((row): CommandPaletteActionItem[] => {
      const item = quickListItemForPaletteItem(row);
      if (item === null) return [];
      const key =
        item.kind === "command" ? item.command : item.kind === "action" ? item.action : null;
      if (inList.has(key)) return [];
      return [
        {
          ...row,
          value: `${QUICK_LIST_ADD_VIEW_PREFIX}${list.id}:${row.value}`,
          keepOpen: false,
          run: async () => {
            if (await quickLists.saveList({ ...list, items: [...list.items, item] })) {
              toastManager.add({
                type: "success",
                title: gt`Added ${{ command: paletteItemTitle(row) }} to ${{ list: list.title }}`,
              });
            }
          },
        },
      ];
    });
    return [
      {
        value: `${QUICK_LIST_ADD_VIEW_PREFIX}${list.id}`,
        label: gt`Add to ${{ list: list.title }}`,
        items,
      },
    ];
  }

  const rootItems: Array<CommandPaletteActionItem | CommandPaletteSubmenuItem> = [
    ...quickLists.lists.map(listRow),
    manageRow,
  ];

  return {
    rootItems,
    /** The rows for a quick list view, or null when `viewValue` is not one. */
    groupsForView(
      viewValue: string | undefined,
      actionItems: ReadonlyArray<CommandPaletteActionItem | CommandPaletteSubmenuItem>,
    ): ReadonlyArray<CommandPaletteGroup> | null {
      if (viewValue === undefined) return null;
      const paletteActions = actionItems.filter(
        (item): item is CommandPaletteActionItem =>
          item.kind === "action" && !isQuickListValue(item.value),
      );
      if (viewValue === QUICK_LISTS_VIEW) {
        return [{ value: QUICK_LISTS_VIEW, label: gt`Quick lists`, items: rootItems }];
      }
      const addId = viewValue.startsWith(QUICK_LIST_ADD_VIEW_PREFIX)
        ? viewValue.slice(QUICK_LIST_ADD_VIEW_PREFIX.length)
        : null;
      const listId =
        addId ??
        (viewValue.startsWith(QUICK_LIST_VIEW_PREFIX)
          ? viewValue.slice(QUICK_LIST_VIEW_PREFIX.length)
          : null);
      if (listId === null) return null;
      const list = quickLists.lists.find((entry) => entry.id === listId);
      if (!list) {
        return [{ value: viewValue, label: gt`This quick list was deleted.`, items: [manageRow] }];
      }
      return addId === null
        ? listGroups(paletteActions, list)
        : addCommandGroups(paletteActions, list);
    },
  };
}
