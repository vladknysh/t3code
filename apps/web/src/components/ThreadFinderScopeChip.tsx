import { FolderIcon, XIcon } from "lucide-react";
import { useGT } from "gt-react";

/**
 * The palette's search scope, on the right of the input: the project Cmd+K looks
 * in first. Clicking it, Tab, or Backspace on an empty query widens to everything.
 */
export function ThreadFinderScopeChip(props: { label: string; onClear: () => void }) {
  const gt = useGT();
  return (
    <button
      type="button"
      className="absolute inset-e-2.5 top-1/2 flex max-w-40 -translate-y-1/2 cursor-pointer items-center gap-1 rounded-full border border-info/32 bg-info/10 px-2 py-0.5 text-info-foreground text-xs hover:bg-info/16"
      aria-label={gt`Searching ${{ scope: props.label }}. Search all projects`}
      // Keeps focus in the input, so typing continues after the click.
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onClear}
    >
      <FolderIcon className="size-3 shrink-0" />
      <span className="truncate">{props.label}</span>
      <XIcon className="size-3 shrink-0 opacity-70" />
    </button>
  );
}
