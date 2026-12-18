import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BellDotIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  Maximize2Icon,
  Rows2Icon,
  XIcon,
} from "lucide-react";
import { useGT } from "gt-react";

import { focusedPane, listPanes } from "../../threadPanes/paneLayout";
import { PANE_COMMANDS, runPaneCommand } from "../../threadPanes/paneActions";
import { useThreadPanesStore } from "../../threadPanes/threadPanesStore";
import type { CommandPaletteActionItem } from "../CommandPalette.logic";
import { ITEM_ICON_CLASS } from "../CommandPalette.logic";

type PaneCommand = (typeof PANE_COMMANDS)[number];

const ICONS: Record<PaneCommand, typeof Columns2Icon> = {
  "pane.splitRight": Columns2Icon,
  "pane.splitDown": Rows2Icon,
  "pane.toggleZoom": Maximize2Icon,
  "pane.focusLeft": ArrowLeftIcon,
  "pane.focusRight": ArrowRightIcon,
  "pane.focusUp": ArrowUpIcon,
  "pane.focusDown": ArrowDownIcon,
  "pane.nextTab": ChevronRightIcon,
  "pane.previousTab": ChevronLeftIcon,
  "pane.closeTab": XIcon,
  "pane.jumpToAttention": BellDotIcon,
};

/** The command palette's pane actions: every pane shortcut, findable by name. */
export function usePaneActionItems(): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const paneCount = useThreadPanesStore((state) => listPanes(state.layout.root).length);
  const focusedTabCount = useThreadPanesStore((state) => focusedPane(state.layout).tabs.length);
  const zoomed = useThreadPanesStore((state) => state.zoomed);
  const titles: Record<PaneCommand, string> = {
    "pane.splitRight": gt`Split right with a new chat`,
    "pane.splitDown": gt`Split down with a new chat`,
    "pane.toggleZoom": zoomed ? gt`Show all panes` : gt`Zoom the focused pane`,
    "pane.focusLeft": gt`Focus the pane to the left`,
    "pane.focusRight": gt`Focus the pane to the right`,
    "pane.focusUp": gt`Focus the pane above`,
    "pane.focusDown": gt`Focus the pane below`,
    "pane.nextTab": gt`Next tab in pane`,
    "pane.previousTab": gt`Previous tab in pane`,
    "pane.closeTab": gt`Close tab in pane`,
    "pane.jumpToAttention": gt`Go to the next thread that needs you`,
  };
  const available = (command: PaneCommand) => {
    if (command === "pane.nextTab" || command === "pane.previousTab") return focusedTabCount > 1;
    if (command === "pane.closeTab") return paneCount > 1 || focusedTabCount > 1;
    if (command === "pane.splitRight" || command === "pane.splitDown") return paneCount < 4;
    if (command === "pane.jumpToAttention") return true;
    return paneCount > 1;
  };
  return PANE_COMMANDS.filter(available).map((command) => {
    const Icon = ICONS[command];
    return {
      kind: "action",
      value: `action:${command}`,
      title: titles[command],
      searchTerms: [titles[command], "pane", "split", "panes", "tab", "zoom", "focus"],
      icon: <Icon className={ITEM_ICON_CLASS} />,
      shortcutCommand: command,
      run: async () => {
        runPaneCommand(command);
      },
    };
  });
}
