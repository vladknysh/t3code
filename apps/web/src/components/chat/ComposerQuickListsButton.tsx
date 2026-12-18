import { useAtomValue } from "@effect/atom-react";
import { quickListOpenCommand } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ZapIcon } from "lucide-react";

import { dispatchCommandPalette } from "../../commandPaletteStore";
import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom, primaryServerSettingsAtom } from "../../state/server";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { ComposerControl, ComposerControlIcon, type ComposerControlSize } from "./ComposerControl";

/**
 * Opens the user's quick lists from the composer: the list itself when there is one, else a
 * picker of all of them. Hidden until a list exists; ⌘K → Manage quick lists creates the first.
 */
export function ComposerQuickListsButton({ size }: { readonly size: ComposerControlSize }) {
  const gt = useGT();
  const lists = useAtomValue(primaryServerSettingsAtom).quickLists;
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const only = lists.length === 1 ? lists[0] : undefined;
  if (lists.length === 0) return null;
  const shortcut = only
    ? shortcutLabelForCommand(keybindings, quickListOpenCommand(only.id))
    : null;
  const label = only ? gt`Quick list: ${{ title: only.title }}` : gt`Quick lists`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <ComposerControl
            size={size}
            aria-label={label}
            data-composer-quick-lists=""
            onClick={() =>
              dispatchCommandPalette(
                only ? { _tag: "OpenQuickList", id: only.id } : { _tag: "OpenQuickList" },
              )
            }
          >
            <ComposerControlIcon icon={ZapIcon} size={size} />
          </ComposerControl>
        }
      />
      <TooltipPopup side="top">
        {shortcut ? gt`${{ label }} (${{ shortcut }})` : label}
      </TooltipPopup>
    </Tooltip>
  );
}
