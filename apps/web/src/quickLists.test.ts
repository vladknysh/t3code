import { describe, expect, it } from "vite-plus/test";

import type { CommandPaletteActionItem } from "./components/CommandPalette.logic";
import { nextQuickListId, quickListItemForPaletteItem } from "./quickLists";

const row = (overrides: Partial<CommandPaletteActionItem>): CommandPaletteActionItem => ({
  kind: "action",
  value: "action:restart-agent-session",
  title: "Restart agent session",
  searchTerms: [],
  icon: null,
  run: async () => {},
  ...overrides,
});

describe("nextQuickListId", () => {
  it("slugs the title and skips ids already taken", () => {
    const taken = [{ id: "git-tools", title: "Git tools", items: [] }];
    expect(nextQuickListId("Daily standup!", taken)).toBe("daily-standup");
    expect(nextQuickListId("Git Tools", taken)).toBe("git-tools-2");
    expect(nextQuickListId("Сборка", taken)).toBe("list");
  });
});

describe("quickListItemForPaletteItem", () => {
  it("stores a row's keybinding command when it has one, else its palette action id", () => {
    expect(quickListItemForPaletteItem(row({ shortcutCommand: "usage.open" }))).toEqual({
      kind: "command",
      command: "usage.open",
    });
    expect(quickListItemForPaletteItem(row({}))).toEqual({
      kind: "action",
      action: "restart-agent-session",
      title: "Restart agent session",
    });
    expect(quickListItemForPaletteItem(row({ value: "thread:abc" }))).toBeNull();
  });

  it("keeps the Space a Space row opens, not its position shortcut", () => {
    const space = row({
      value: "action:space:work",
      title: "Work",
      shortcutCommand: "spaces.jump.2",
    });
    expect(quickListItemForPaletteItem(space)).toEqual({
      kind: "action",
      action: "space:work",
      title: "Work",
    });
  });
});
