import type { SidebarSpace } from "@t3tools/contracts";
import { spaceColor, type SpaceColor } from "@t3tools/shared/sidebarSpaces";

import { cn } from "~/lib/utils";
import { ThreadGroupIcon } from "../ProjectFavicon";

// Whole class names, so Tailwind sees each one.
export const SPACE_DOT_CLASS: Record<SpaceColor, string> = {
  blue: "bg-blue-500",
  violet: "bg-violet-500",
  pink: "bg-pink-500",
  red: "bg-red-500",
  orange: "bg-orange-500",
  yellow: "bg-yellow-500",
  green: "bg-green-500",
  gray: "bg-zinc-500",
};

/** A Space's icon when it has one (drawn like a thread group's), else its color dot. */
export function SpaceMark(props: {
  readonly space: Pick<SidebarSpace, "color" | "icon">;
  readonly className?: string;
}) {
  const { icon } = props.space;
  return icon === undefined ? (
    <span
      aria-hidden
      className={cn(
        "size-2.5 shrink-0 rounded-full",
        SPACE_DOT_CLASS[spaceColor(props.space.color)],
        props.className,
      )}
    />
  ) : (
    <ThreadGroupIcon icon={icon} className={cn("size-3 shrink-0", props.className)} />
  );
}
