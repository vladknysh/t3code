import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { type QuickList, type QuickListId, quickListOpenCommand } from "@t3tools/contracts";
import { msg, useMessages } from "gt-react";

import { toastManager } from "../components/ui/toast";
import {
  decodeProjectScriptKeybindingRule,
  keybindingValueForCommand,
} from "../lib/projectScriptKeybindings";
import { upsertQuickList } from "../quickLists";
import { usePrimaryEnvironmentId } from "../state/environments";
import {
  primaryServerKeybindingsAtom,
  primaryServerSettingsAtom,
  serverEnvironment,
} from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

/**
 * The primary environment's quick lists, and the writes the Settings page and the palette share:
 * lists go to `settings.json` → `quickLists`, shortcuts to keybindings.json. Agents make the same
 * changes through the server's QuickListService (t3_quick_list_save / t3_quick_list_delete).
 */
export function useQuickLists() {
  const m = useMessages();
  const environmentId = usePrimaryEnvironmentId();
  const lists = useAtomValue(primaryServerSettingsAtom).quickLists;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "quick lists update");
  const upsertKeybinding = useAtomCommand(
    serverEnvironment.upsertKeybinding,
    "quick list shortcut update",
  );
  const removeKeybinding = useAtomCommand(
    serverEnvironment.removeKeybinding,
    "quick list shortcut removal",
  );

  const reportFailure = (result: AtomCommandResult<unknown, unknown>): boolean => {
    if (result._tag !== "Failure") return true;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Quick list not saved")),
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? error.message)
            : m(msg("An error occurred.")),
      });
    }
    return false;
  };

  const shortcutFor = (id: QuickListId): string | null =>
    keybindingValueForCommand(keybindings, quickListOpenCommand(id));

  async function saveAll(next: ReadonlyArray<QuickList>): Promise<boolean> {
    if (environmentId === null) return false;
    return reportFailure(
      await updateSettings({ environmentId, input: { patch: { quickLists: next } } }),
    );
  }

  /** Binds the list's open command to `shortcut` (`mod+shift+m`), or unbinds it with null. */
  async function setShortcut(id: QuickListId, shortcut: string | null): Promise<boolean> {
    if (environmentId === null) return false;
    const command = quickListOpenCommand(id);
    const previousValue = shortcutFor(id);
    let previous;
    let next;
    try {
      previous = previousValue
        ? decodeProjectScriptKeybindingRule({ keybinding: previousValue, command })
        : null;
      next = decodeProjectScriptKeybindingRule({ keybinding: shortcut, command });
    } catch (error) {
      toastManager.add({
        type: "error",
        title: m(msg("Quick list not saved")),
        description: thrownErrorMessage(error, m) ?? m(msg("An error occurred.")),
      });
      return false;
    }
    if (next) {
      return reportFailure(
        await upsertKeybinding({
          environmentId,
          input: previous && previous.key !== next.key ? { ...next, replace: previous } : next,
        }),
      );
    }
    if (previous) return reportFailure(await removeKeybinding({ environmentId, input: previous }));
    return true;
  }

  return {
    /** Null when no environment is primary, so there is nowhere to save. */
    environmentId,
    lists,
    shortcutFor,
    saveList: (list: QuickList) => saveAll(upsertQuickList(lists, list)),
    async deleteList(id: QuickListId): Promise<boolean> {
      if (!(await saveAll(lists.filter((list) => list.id !== id)))) return false;
      return setShortcut(id, null);
    },
    setShortcut,
  };
}
