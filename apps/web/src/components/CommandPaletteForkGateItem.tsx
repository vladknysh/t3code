import { ShieldCheckIcon } from "lucide-react";
import { useGT } from "gt-react";

import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";
import { useForkGate } from "./sidebar/useForkGate";

/** The fork release gate's next step, the same one the sidebar shield button offers. */
export function useCommandPaletteForkGateItem(): CommandPaletteActionItem | null {
  const gt = useGT();
  const { action, runAction } = useForkGate();
  if (action === null) return null;
  const title = {
    sync: gt`Install approved fork build on all machines`,
    verify: gt`Check fork build against newest nightly`,
    approve: gt`Approve checked fork build`,
  }[action];
  return {
    kind: "action",
    value: `fork-gate:${action}`,
    title,
    searchTerms: ["fork", "update", "install", "nightly", "release", action],
    icon: <ShieldCheckIcon className={ITEM_ICON_CLASS} />,
    run: runAction,
  };
}
