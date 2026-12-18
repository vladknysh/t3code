import {
  SPACE_JUMP_KEYBINDING_COMMANDS,
  type ResolvedKeybindingsConfig,
  type SidebarSpace,
  type SidebarSpaces,
} from "@t3tools/contracts";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { ListFilterIcon, PlusIcon } from "lucide-react";
import { type MouseEvent as ReactMouseEvent, useRef, useState } from "react";

import { contextMenuSourceOf } from "~/contextMenuSource";
import { changeSidebarSpaces } from "~/hooks/sidebarSpacesStore";
import { shortcutLabelForCommand } from "~/keybindings";
import { readLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import {
  projectDefaultSpace,
  projectInSpace,
  SPACE_COLORS,
  spaceColor,
  type SpaceColor,
  type SpaceView,
} from "@t3tools/shared/sidebarSpaces";
import { ProjectFavicon } from "../ProjectFavicon";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Popover, PopoverPopup } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  type AttentionCounts,
  AttentionCountItems,
  attentionCountsLabel,
} from "./SidebarAttentionCount";
import { openSpaceIconDialog } from "./SpaceIconDialog";
import { SPACE_DOT_CLASS, SpaceMark } from "./SpaceMark";
import {
  deleteSidebarSpace,
  moveSidebarSpace,
  openSpaceEditor,
  sidebarProjectMachineKeys,
  useSpaceEditorStore,
} from "./useSidebarSpaces";

// Whole class names, so Tailwind sees each one.
const PILL_CLASS: Record<SpaceColor, string> = {
  blue: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  violet: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  pink: "bg-pink-500/15 text-pink-700 dark:text-pink-300",
  red: "bg-red-500/15 text-red-700 dark:text-red-300",
  orange: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  yellow: "bg-yellow-500/20 text-yellow-800 dark:text-yellow-200",
  green: "bg-green-500/15 text-green-700 dark:text-green-300",
  gray: "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300",
};

function jumpShortcutLabel(index: number, keybindings: ResolvedKeybindingsConfig) {
  const command = SPACE_JUMP_KEYBINDING_COMMANDS[index];
  return command === undefined ? null : shortcutLabelForCommand(keybindings, command);
}

function AttentionPip() {
  return (
    <span
      aria-hidden
      className="pointer-events-none absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-warning ring-2 ring-sidebar"
    />
  );
}

export interface SidebarSpacesRowProps {
  readonly state: SidebarSpaces;
  readonly view: SpaceView;
  readonly attentionViews: ReadonlySet<SpaceView>;
  /** Open (not settled) threads per Space; the active Space's pill shows its number. */
  readonly openThreadCounts: ReadonlyMap<SpaceView, number>;
  /** The active Space's working, waiting, needs-you and done counts, for its status line. */
  readonly activeViewCounts: AttentionCounts;
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly onSwitch: (view: SpaceView) => void;
  readonly onCreate: () => void;
  /** Set while the environment filter hides some threads, so a sparse Space reads as filtered. */
  readonly onShowAllEnvironments: (() => void) | null;
}

/**
 * The Inbox ring, one dot per Space (the active one as a named pill with its thread count), a "+"
 * to add one, and under it the active Space's status line. With no Space yet it is a labelled
 * "New Space" button, so Spaces are found without the palette.
 */
export function SidebarSpacesRow({
  state,
  view,
  attentionViews,
  openThreadCounts,
  activeViewCounts,
  projectGroups,
  keybindings,
  onSwitch,
  onCreate,
  onShowAllEnvironments,
}: SidebarSpacesRowProps) {
  const gt = useGT();
  const inboxShortcut = shortcutLabelForCommand(keybindings, "spaces.inbox");
  const inboxLabel = inboxShortcut ? gt`Inbox (${{ shortcut: inboxShortcut }})` : gt`Inbox`;
  if (state.spaces.length === 0) {
    return (
      <div className="px-2 pt-1">
        <button
          type="button"
          onClick={onCreate}
          className="flex h-5 cursor-pointer items-center gap-1 rounded-full px-1.5 text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <PlusIcon aria-hidden className="size-3" />
          <T>New Space</T>
        </button>
      </div>
    );
  }
  const activeSpace = state.spaces.find((space) => space.id === view);
  const activeName = view === "inbox" ? gt`Inbox` : activeSpace?.name;
  return (
    <div className="flex min-w-0 flex-col">
      <div
        role="toolbar"
        aria-label={gt`Spaces`}
        className="flex min-w-0 flex-wrap items-center gap-1 px-2 pt-1"
      >
        <SharedTooltipTrigger
          label={inboxLabel}
          render={
            <button
              type="button"
              aria-label={gt`Inbox`}
              aria-pressed={view === "inbox"}
              onClick={() => onSwitch("inbox")}
              className={cn(
                "relative flex h-5 cursor-pointer items-center gap-1.5 rounded-full px-1.5 text-xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
                view === "inbox" && "bg-sidebar-row-hover text-sidebar-foreground",
              )}
            />
          }
        >
          <span aria-hidden className="size-2.5 rounded-full border-2 border-current" />
          {view === "inbox" ? (
            <>
              <span>
                <T>Inbox</T>
              </span>
              <SpaceThreadCount count={openThreadCounts.get("inbox") ?? 0} />
            </>
          ) : null}
          {attentionViews.has("inbox") ? <AttentionPip /> : null}
        </SharedTooltipTrigger>
        {state.spaces.map((space, index) => (
          <SpaceDot
            key={space.id}
            space={space}
            state={state}
            active={view === space.id}
            first={index === 0}
            last={index === state.spaces.length - 1}
            attention={attentionViews.has(space.id)}
            threadCount={openThreadCounts.get(space.id) ?? 0}
            shortcutLabel={jumpShortcutLabel(index, keybindings)}
            projectGroups={projectGroups}
            onSwitch={onSwitch}
          />
        ))}
        <SharedTooltipTrigger
          label={gt`New Space`}
          render={
            <Button
              type="button"
              size="icon-micro"
              variant="ghost-muted"
              aria-label={gt`New Space`}
              onClick={onCreate}
            />
          }
        >
          <PlusIcon />
        </SharedTooltipTrigger>
        {onShowAllEnvironments ? (
          <SharedTooltipTrigger
            label={gt`Some environments are hidden. Show all`}
            render={
              <button
                type="button"
                onClick={onShowAllEnvironments}
                className="ml-auto flex h-5 cursor-pointer items-center gap-1 rounded-full px-1.5 text-xs text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset"
              />
            }
          >
            <ListFilterIcon aria-hidden className="size-3" />
            <T>Filtered</T>
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {activeName === undefined ? null : (
        <SpaceStatusLine name={activeName} space={activeSpace} counts={activeViewCounts} />
      )}
    </div>
  );
}

/** The active pill's open-thread count. */
function SpaceThreadCount(props: { readonly count: number }) {
  return <span className="tabular-nums opacity-70">{props.count}</span>;
}

/**
 * What runs in the active Space, as the footer chip shows it for everything: the same icons,
 * colors and rules, only this Space's threads. Read-only; the footer chip lists the threads.
 */
function SpaceStatusLine(props: {
  readonly name: string;
  readonly space: SidebarSpace | undefined;
  readonly counts: AttentionCounts;
}) {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-label={`${props.name}: ${attentionCountsLabel(gt, props.counts)}`}
      className="flex min-w-0 items-center justify-between gap-2 px-3 pt-1 text-xs text-sidebar-muted-foreground"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        {props.space?.icon === undefined ? null : <SpaceMark space={props.space} />}
        <span className="min-w-0 truncate">
          <T>
            In <Var>{props.name}</Var>
          </T>
        </span>
      </span>
      <span className="flex h-5 shrink-0 items-center rounded-full border border-sidebar-border px-1.5">
        <AttentionCountItems counts={props.counts} />
      </span>
    </div>
  );
}

function SpaceDot(props: {
  readonly space: SidebarSpace;
  readonly state: SidebarSpaces;
  readonly active: boolean;
  readonly first: boolean;
  readonly last: boolean;
  readonly attention: boolean;
  readonly threadCount: number;
  readonly shortcutLabel: string | null;
  readonly projectGroups: readonly SidebarProjectSnapshot[];
  readonly onSwitch: (view: SpaceView) => void;
}) {
  const { space, active } = props;
  const gt = useGT();
  const m = useMessages();
  const anchorRef = useRef<HTMLButtonElement>(null);
  const editorTarget = useSpaceEditorStore((store) =>
    store.target?.id === space.id ? store.target : null,
  );
  const color = spaceColor(space.color);
  const label = props.shortcutLabel
    ? gt`${{ name: space.name }} (${{ shortcut: props.shortcutLabel }})`
    : space.name;

  const showMenu = async (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    const api = readLocalApi();
    if (!api) return;
    const clicked = await api.contextMenu.show(
      [
        { id: "rename", label: gt`Rename…` },
        { id: "icon", label: gt`Change icon…` },
        {
          id: "color",
          label: gt`Change color`,
          children: SPACE_COLORS.map((swatch) => ({
            id: `color:${swatch}`,
            label: m(SPACE_COLOR_LABELS[swatch]),
            checked: swatch === color,
          })),
        },
        { id: "projects", label: gt`Add or remove projects…` },
        ...(props.first ? [] : [{ id: "move-left", label: gt`Move left`, separatorBefore: true }]),
        ...(props.last
          ? []
          : [{ id: "move-right", label: gt`Move right`, separatorBefore: props.first }]),
        { id: "delete", label: gt`Delete Space`, destructive: true, separatorBefore: true },
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (clicked === null) return;
    if (clicked === "rename") openSpaceEditor(space.id, "name");
    else if (clicked === "icon") openSpaceIconDialog(space.id, props.threadCount);
    else if (clicked === "projects") openSpaceEditor(space.id, "projects");
    else if (clicked === "move-left") moveSidebarSpace(space.id, -1);
    else if (clicked === "move-right") moveSidebarSpace(space.id, 1);
    else if (clicked === "delete") void deleteSidebarSpace(space.id, m);
    else if (clicked.startsWith("color:")) {
      void changeSidebarSpaces({
        _tag: "update",
        spaceId: space.id,
        color: clicked.slice("color:".length),
      });
    }
  };

  return (
    <Popover
      open={editorTarget !== null}
      onOpenChange={(open) => {
        if (!open) useSpaceEditorStore.setState({ target: null });
      }}
    >
      <SharedTooltipTrigger
        label={label}
        disabled={editorTarget !== null}
        render={
          <button
            ref={anchorRef}
            type="button"
            aria-label={space.name}
            aria-pressed={active}
            data-space-id={space.id}
            onClick={() => props.onSwitch(space.id)}
            onContextMenu={(event) => void showMenu(event)}
            className={cn(
              "relative flex h-5 min-w-5 cursor-pointer items-center justify-center gap-1.5 rounded-full text-xs font-medium outline-none focus-visible:ring-1 focus-visible:ring-ring focus-visible:ring-inset",
              active
                ? [
                    "max-w-32 px-1.5 hover:brightness-95 dark:hover:brightness-110",
                    PILL_CLASS[color],
                  ]
                : "hover:bg-sidebar-row-hover",
            )}
          />
        }
      >
        <SpaceMark space={space} />
        {active ? (
          <>
            <span className="min-w-0 truncate">{space.name}</span>
            <SpaceThreadCount count={props.threadCount} />
          </>
        ) : null}
        {props.attention ? <AttentionPip /> : null}
      </SharedTooltipTrigger>
      {editorTarget ? (
        <PopoverPopup anchor={anchorRef} align="start" width="sm" padding="compact">
          <SpaceEditor
            space={space}
            threadCount={props.threadCount}
            state={props.state}
            focus={editorTarget.focus}
            projectGroups={props.projectGroups}
          />
        </PopoverPopup>
      ) : null}
    </Popover>
  );
}

const SPACE_COLOR_LABELS: Record<SpaceColor, string | Msg> = {
  blue: msg({ context: "color name" })`Blue`,
  violet: msg({ context: "color name" })`Violet`,
  pink: msg({ context: "color name" })`Pink`,
  red: msg({ context: "color name" })`Red`,
  orange: msg({ context: "color name" })`Orange`,
  yellow: msg({ context: "color name" })`Yellow`,
  green: msg({ context: "color name" })`Green`,
  gray: msg({ context: "color name" })`Gray`,
};

/** Name, color and project memberships of one Space. Every change saves as it happens. */
function SpaceEditor(props: {
  readonly space: SidebarSpace;
  readonly threadCount: number;
  readonly state: SidebarSpaces;
  readonly focus: "name" | "projects";
  readonly projectGroups: readonly SidebarProjectSnapshot[];
}) {
  const { space, state } = props;
  const gt = useGT();
  const m = useMessages();
  const [name, setName] = useState(space.name);
  const commitName = () => {
    const trimmed = name.trim();
    if (trimmed.length > 0 && trimmed !== space.name) {
      void changeSidebarSpaces({ _tag: "update", spaceId: space.id, name: trimmed });
    }
  };
  const color = spaceColor(space.color);
  const projects = props.projectGroups.filter((group) => !group.archived);
  return (
    <div className="flex flex-col gap-3">
      <Input
        aria-label={gt`Space name`}
        value={name}
        maxLength={80}
        autoFocus={props.focus === "name"}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setName(event.currentTarget.value)}
        onBlur={commitName}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitName();
            useSpaceEditorStore.setState({ target: null });
          }
        }}
      />
      <div role="radiogroup" aria-label={gt`Color`} className="flex items-center gap-1.5">
        {SPACE_COLORS.map((swatch) => (
          <button
            key={swatch}
            type="button"
            role="radio"
            aria-checked={swatch === color}
            aria-label={m(SPACE_COLOR_LABELS[swatch])}
            onClick={() =>
              void changeSidebarSpaces({ _tag: "update", spaceId: space.id, color: swatch })
            }
            className={cn(
              "size-5 cursor-pointer rounded-full outline-none hover:ring-2 hover:ring-border hover:ring-inset focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              SPACE_DOT_CLASS[swatch],
              swatch === color && "ring-2 ring-foreground/70 ring-inset",
            )}
          />
        ))}
      </div>
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="self-start"
        onClick={() => {
          useSpaceEditorStore.setState({ target: null });
          openSpaceIconDialog(space.id, props.threadCount);
        }}
      >
        {space.icon === undefined ? null : <SpaceMark space={space} />}
        {space.icon === undefined ? <T>Add icon…</T> : <T>Change icon…</T>}
      </Button>
      <div className="flex flex-col gap-0.5">
        <span className="px-1 text-xs font-medium text-muted-foreground">
          <T>Projects</T>
        </span>
        <div className="flex max-h-56 flex-col overflow-y-auto">
          {projects.length === 0 ? (
            <span className="px-1 py-1 text-sm text-muted-foreground">
              <T>No projects yet.</T>
            </span>
          ) : null}
          {projects.map((group, index) => (
            <SpaceProjectRow
              key={group.projectKey}
              group={group}
              space={space}
              isDefault={projectDefaultSpace(state, sidebarProjectMachineKeys(group)) === space.id}
              autoFocus={props.focus === "projects" && index === 0}
            />
          ))}
        </div>
      </div>
      <Button
        type="button"
        size="xs"
        variant="ghost-destructive"
        onClick={() => {
          useSpaceEditorStore.setState({ target: null });
          deleteSidebarSpace(space.id, m);
        }}
      >
        <T>Delete Space</T>
      </Button>
    </div>
  );
}

function SpaceProjectRow(props: {
  readonly group: SidebarProjectSnapshot;
  readonly space: SidebarSpace;
  readonly isDefault: boolean;
  readonly autoFocus: boolean;
}) {
  const { group, space } = props;
  const projectKeys = sidebarProjectMachineKeys(group);
  const member = projectInSpace(space, projectKeys);
  const setMember = (member: boolean) =>
    void changeSidebarSpaces({
      _tag: "setProjectMembership",
      spaceId: space.id,
      projectKeys,
      member,
    });
  return (
    <div className="group/project flex h-7 items-center gap-2 rounded-md px-1 hover:bg-accent">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-sm">
        <Checkbox
          checked={member}
          autoFocus={props.autoFocus}
          onCheckedChange={(checked) => setMember(checked === true)}
        />
        <ProjectFavicon
          project={group}
          fallbackProjects={groupIconFallbacks(group.memberProjects, group)}
          className="size-4 shrink-0"
          defer
        />
        <span className="min-w-0 truncate">{group.displayName}</span>
      </label>
      {member && props.isDefault ? (
        <span className="shrink-0 text-xs text-muted-foreground">
          <T>Default</T>
        </span>
      ) : member ? (
        <Button
          type="button"
          size="micro"
          variant="ghost-muted"
          className="shrink-0"
          onClick={() =>
            void changeSidebarSpaces({
              _tag: "setProjectDefault",
              spaceId: space.id,
              projectKeys,
            })
          }
        >
          <T>Make default</T>
        </Button>
      ) : null}
    </div>
  );
}
