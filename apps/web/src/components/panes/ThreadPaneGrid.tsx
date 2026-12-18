import { useAtomValue } from "@effect/atom-react";
import type { KeybindingCommand } from "@t3tools/contracts";
import {
  BellDotIcon,
  Columns2Icon,
  Maximize2Icon,
  Minimize2Icon,
  Rows2Icon,
  XIcon,
} from "lucide-react";
import { useGT, useMessages } from "gt-react";
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { shortcutLabelForCommand } from "../../keybindings";
import { cn } from "../../lib/utils";
import { isElectron } from "../../env";
import { useQuietThreadShell, useQuietThreadShells } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { resolvePaneAttention, type PaneAttention } from "../../threadPanes/paneAttention";
import {
  activeTab,
  findTab,
  focusedPane,
  isMultiPaneLayout,
  listPanes,
  paneRects,
  paneTabKey,
  replaceTab,
  removeTabByKey,
  setSplitRatio,
  splitRects,
  type PaneLeaf,
  type PaneRect,
  type PaneTab,
  type SplitDirection,
  type SplitPath,
} from "../../threadPanes/paneLayout";
import {
  closePaneById,
  closePaneTabByKey,
  focusFollowsTabKey,
  focusPaneById,
  jumpToAttention,
  showPaneTab,
  splitWithNewChat,
  toggleZoom,
} from "../../threadPanes/paneActions";
import {
  commitLayout,
  deriveRouteLayout,
  readLayout,
  syncRouteTarget,
  useThreadPanesStore,
} from "../../threadPanes/threadPanesStore";
import type { ThreadRouteTarget } from "../../threadRoutes";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../../workspaceTitlebar";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { ThreadRouteView, type PaneRedirect } from "../ThreadRouteView";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

/** Whether the main area shows panes instead of the single thread view. */
export function useMultiPaneLayout(target: ThreadRouteTarget | null): boolean {
  return useThreadPanesStore(
    (state) => target !== null && isMultiPaneLayout(deriveRouteLayout(state, target)),
  );
}

/** Keeps the stored layout on the route: the route is the focused pane's active tab. */
export function ThreadPaneRouteSync({ target }: { target: ThreadRouteTarget | null }) {
  // Syncing an unchanged route changes nothing, so a new target object each render is harmless.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the router into the pane store, which persists the layout
  useEffect(() => {
    if (target !== null) syncRouteTarget(target);
  }, [target]);
  return null;
}

const ATTENTION_RING_CLASS: Record<PaneAttention, string> = {
  approval: "ring-amber-500/70 dark:ring-amber-300/60",
  input: "ring-indigo-500/70 dark:ring-indigo-300/60",
  failed: "ring-destructive/70",
  done: "ring-success/60",
};

/**
 * The main area as split panes. Panes are siblings under one parent, keyed by pane id and placed
 * by absolute position, so moving focus or resizing never remounts a chat.
 */
export function ThreadPaneGrid({
  target,
  background,
}: {
  target: ThreadRouteTarget;
  background: boolean;
}) {
  // Derived here, not in a selector: a selector must return the same object for the same state.
  const storedLayout = useThreadPanesStore((state) => state.layout);
  const pendingSplit = useThreadPanesStore((state) => state.pendingSplit);
  const layout = deriveRouteLayout({ layout: storedLayout, pendingSplit }, target);
  const zoomed = useThreadPanesStore((state) => state.zoomed);
  const panes = listPanes(layout.root);
  const rects = new Map(paneRects(layout.root).map((entry) => [entry.id, entry.rect]));
  const splits = splitRects(layout.root);
  const gridRef = useRef<HTMLDivElement>(null);
  const multiple = panes.length > 1;

  return (
    <SidebarInset
      className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh"
      inert={background}
    >
      <div ref={gridRef} className="@container relative min-h-0 flex-1" data-thread-pane-grid="">
        {panes.map((pane) => {
          const focused = pane.id === layout.focusedPaneId;
          const shown = !zoomed || focused;
          return (
            <ThreadPane
              key={pane.id}
              pane={pane}
              rect={zoomed ? FULL_RECT : (rects.get(pane.id) ?? FULL_RECT)}
              focused={focused}
              shown={shown}
              multiple={multiple}
              zoomed={zoomed}
              paneCount={panes.length}
              background={background}
              // The route renders the focused pane, so it shows the route even mid-navigation.
              tab={focused ? target : activeTab(pane)}
            />
          );
        })}
        {zoomed
          ? null
          : splits.map((split) => (
              <SplitHandle
                key={split.path.join("/") || "root"}
                gridRef={gridRef}
                path={split.path}
                dir={split.dir}
                ratio={split.ratio}
                rect={split.rect}
              />
            ))}
      </div>
    </SidebarInset>
  );
}

const FULL_RECT: PaneRect = { x: 0, y: 0, w: 1, h: 1 };

function rectStyle(rect: PaneRect): CSSProperties {
  return {
    "--pane-x": `${rect.x * 100}%`,
    "--pane-y": `${rect.y * 100}%`,
    "--pane-w": `${rect.w * 100}%`,
    "--pane-h": `${rect.h * 100}%`,
  } as CSSProperties;
}

function ThreadPane({
  pane,
  rect,
  focused,
  shown,
  multiple,
  zoomed,
  paneCount,
  background,
  tab,
}: {
  pane: PaneLeaf;
  rect: PaneRect;
  focused: boolean;
  shown: boolean;
  multiple: boolean;
  zoomed: boolean;
  paneCount: number;
  background: boolean;
  tab: PaneTab | null;
}) {
  const seenAt = useThreadPanesStore((state) =>
    tab === null ? undefined : state.seenAtByKey[paneTabKey(tab)],
  );
  const shell = useQuietThreadShell(tab?.kind === "server" ? tab.threadRef : null);
  const attention = resolvePaneAttention(shell, seenAt, focused);
  const onRedirect = useStableCallback((redirect: PaneRedirect) => {
    if (tab === null) return;
    const key = paneTabKey(tab);
    // The focused tab is the route, so it closes the way the close button does.
    if (redirect.to === "home" && focused) {
      closePaneTabByKey(key);
      return;
    }
    const layout = readLayout();
    commitLayout(
      redirect.to === "home"
        ? removeTabByKey(layout, key)
        : replaceTab(layout, key, { kind: "server", threadRef: redirect.threadRef }),
    );
  });
  // Pointer down, not click: the press lands in the pane it started in, already focused.
  const focusThisPane = () => {
    if (!focused && !background) focusPaneById(pane.id);
  };
  // The pane bar's tabs and buttons say where to go themselves; focusing first would race them.
  const focusThisPaneFromPointer = (event: ReactPointerEvent) => {
    if (event.target instanceof Element && event.target.closest("[data-pane-bar]")) return;
    focusThisPane();
  };
  // Tabbing into a pane focuses it; a chat restoring its own focus must not.
  const focusThisPaneFromKeyboard = () => {
    if (focusFollowsTabKey()) focusThisPane();
  };
  const atTop = rect.y === 0;
  const atLeft = rect.x === 0;
  const atRight = rect.x + rect.w > 0.999;
  // Hidden with CSS, not <Activity>: hiding an Activity tears down its effects, which destroys the
  // chat's editor, and the reveal then read the dead editor's view and crashed the window.
  return (
    <section
      data-thread-pane={pane.id}
      data-thread-pane-focused={focused ? "true" : "false"}
      className={cn(
        "absolute top-(--pane-y) left-(--pane-x) flex h-(--pane-h) w-(--pane-w) min-h-0 min-w-0 flex-col overflow-hidden",
        !shown && "hidden",
        // Narrow windows show only the focused pane.
        !focused && "@max-[52rem]:hidden",
        focused && "@max-[52rem]:inset-0 @max-[52rem]:size-full",
      )}
      style={rectStyle(rect)}
      onPointerDownCapture={focusThisPaneFromPointer}
      onFocusCapture={focusThisPaneFromKeyboard}
    >
      <PaneBar
        pane={pane}
        focused={focused}
        multiple={multiple}
        zoomed={zoomed}
        paneCount={paneCount}
        reserveLeftInset={(atTop && atLeft) || zoomed}
        reserveRightInset={(atTop && atRight) || zoomed}
        dragRegion={isElectron && (atTop || zoomed)}
      />
      {/* Fixed chrome inside a chat (right panel controls) sits in its own pane, not the window. */}
      <div className="relative min-h-0 flex-1 [contain:layout] [--workspace-controls-right:0.75rem] [--workspace-controls-top:0px] [--workspace-native-controls-inset:0px] [--workspace-titlebar-content-left:1.25rem]">
        {tab === null ? null : (
          <ThreadRouteView target={tab} background={background} pane={{ focused, onRedirect }} />
        )}
      </div>
      {attention === null ? null : (
        <div
          aria-hidden
          className={cn(
            // A rounded frame inside the pane, like T3's cards, not a square border at its edge.
            "pointer-events-none absolute inset-1 z-40 rounded-2xl ring-2 ring-inset",
            ATTENTION_RING_CLASS[attention],
          )}
          data-pane-attention={attention}
        />
      )}
    </section>
  );
}

function usePaneShortcutLabel(command: KeybindingCommand): string | null {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  return shortcutLabelForCommand(keybindings, command);
}

function PaneActionButton({
  command,
  label,
  onClick,
  children,
}: {
  command: KeybindingCommand | null;
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = command === null ? null : shortcutLabelForCommand(keybindings, command);
  return (
    <SharedTooltipTrigger
      render={
        <Button variant="ghost-muted" size="icon-xs" aria-label={label} onClick={onClick}>
          {children}
        </Button>
      }
      label={shortcut ? `${label} (${shortcut})` : label}
      side="bottom"
    />
  );
}

function PaneBar({
  pane,
  focused,
  multiple,
  zoomed,
  paneCount,
  reserveLeftInset,
  reserveRightInset,
  dragRegion,
}: {
  pane: PaneLeaf;
  focused: boolean;
  multiple: boolean;
  zoomed: boolean;
  paneCount: number;
  reserveLeftInset: boolean;
  reserveRightInset: boolean;
  dragRegion: boolean;
}) {
  const gt = useGT();
  const zoomLabel = usePaneShortcutLabel("pane.toggleZoom");
  return (
    <div
      className={cn(
        "flex h-9 shrink-0 items-center gap-1 border-b border-border/70 px-1.5 text-xs",
        reserveLeftInset && COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
        reserveRightInset && "wco:pr-(--workspace-native-controls-inset)",
        dragRegion && "drag-region",
      )}
      data-pane-bar=""
    >
      <div
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
        role="tablist"
      >
        {pane.tabs.map((tab, index) => (
          <PaneTabButton
            key={paneTabKey(tab)}
            tab={tab}
            selected={index === pane.active}
            paneFocused={focused}
            closable={multiple || pane.tabs.length > 1}
            onSelect={() => showPaneTab(tab)}
            onClose={() => closePaneTabByKey(paneTabKey(tab))}
          />
        ))}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {focused ? <AttentionJumpButton /> : null}
        {multiple && focused ? <NarrowPaneSwitcher paneId={pane.id} /> : null}
        {zoomed ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="xs"
                aria-label={gt`Show all panes`}
                onClick={() => toggleZoom()}
              >
                <Minimize2Icon />
                {gt`Zoomed, ${{ count: paneCount }} panes`}
              </Button>
            }
            label={zoomLabel ? gt`Show all panes (${{ shortcut: zoomLabel }})` : gt`Show all panes`}
            side="bottom"
          />
        ) : null}
        <PaneActionButton
          command="pane.splitRight"
          label={gt`Split right with a new chat`}
          onClick={() => splitWithNewChat("row")}
        >
          <Columns2Icon />
        </PaneActionButton>
        <PaneActionButton
          command="pane.splitDown"
          label={gt`Split down with a new chat`}
          onClick={() => splitWithNewChat("column")}
        >
          <Rows2Icon />
        </PaneActionButton>
        {multiple && !zoomed ? (
          <PaneActionButton
            command="pane.toggleZoom"
            label={gt`Zoom this pane`}
            onClick={() => toggleZoom(pane.id)}
          >
            <Maximize2Icon />
          </PaneActionButton>
        ) : null}
        {multiple ? (
          <PaneActionButton
            command={null}
            label={gt`Close pane`}
            onClick={() => closePaneById(pane.id)}
          >
            <XIcon />
          </PaneActionButton>
        ) : null}
      </div>
    </div>
  );
}

function PaneTabButton({
  tab,
  selected,
  paneFocused,
  closable,
  onSelect,
  onClose,
}: {
  tab: PaneTab;
  selected: boolean;
  paneFocused: boolean;
  closable: boolean;
  onSelect: () => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const shell = useQuietThreadShell(tab.kind === "server" ? tab.threadRef : null);
  // A tab whose thread left the list (archived, deleted) keeps its last title, marked
  // unavailable; opening it closes it.
  const [lastTitle, setLastTitle] = useState<string | null>(null);
  if (shell !== null && shell.title !== lastTitle) setLastTitle(shell.title);
  const gone = tab.kind === "server" && shell === null && lastTitle !== null;
  const title =
    tab.kind === "draft"
      ? gt`New chat`
      : (shell?.title ??
        (lastTitle === null ? gt`Thread` : gt`${{ title: lastTitle }} (unavailable)`));
  const pill = shell === null ? null : resolveThreadStatusPill({ thread: shell });
  const closeShortcut = usePaneShortcutLabel("pane.closeTab");
  return (
    <div
      className={cn(
        "group/pane-tab relative flex h-7 max-w-56 min-w-0 shrink-0 items-center gap-1.5 rounded-md pr-0.5 pl-2.5 transition-colors",
        // Filled like the sidebar's open thread row: the focused pane's open tab is the solid one.
        selected &&
          paneFocused &&
          "bg-sidebar-row-active text-foreground light:ring-1 light:ring-inset light:ring-sidebar-border/70",
        selected && !paneFocused && "bg-sidebar-row-hover text-foreground/80",
        !selected && "text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 self-stretch text-left outline-none focus-visible:underline"
        onClick={onSelect}
      >
        {pill === null ? null : (
          <span
            aria-label={messages(pill.label)}
            className={cn("size-1.5 shrink-0 rounded-full", pill.dotClass)}
          />
        )}
        <span className={cn("truncate", gone && "line-through opacity-60")}>{title}</span>
      </button>
      {closable ? (
        <span
          className={cn(
            "flex focus-within:opacity-100 group-hover/pane-tab:opacity-100",
            selected ? "opacity-100" : "opacity-0",
          )}
        >
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost-muted"
                size="icon-xs"
                aria-label={gt`Close ${{ title }}`}
                onClick={onClose}
              >
                <XIcon />
              </Button>
            }
            label={closeShortcut ? gt`Close tab (${{ shortcut: closeShortcut }})` : gt`Close tab`}
            side="bottom"
          />
        </span>
      ) : null}
    </div>
  );
}

/** A narrow window shows one pane; this says which and moves to the next. */
function NarrowPaneSwitcher({ paneId }: { paneId: string }) {
  const gt = useGT();
  const root = useThreadPanesStore((state) => state.layout.root);
  const ids = listPanes(root).map((pane) => pane.id);
  const index = ids.indexOf(paneId);
  const next = ids[(index + 1) % ids.length];
  return (
    <span className="hidden @max-[52rem]:flex">
      <SharedTooltipTrigger
        render={
          <Button
            variant="ghost-muted"
            size="xs"
            aria-label={gt`Show the next pane`}
            onClick={() => next !== undefined && focusPaneById(next)}
          >
            {gt`Pane ${{ index: index + 1 }} of ${{ count: ids.length }}`}
          </Button>
        }
        label={gt`Show the next pane`}
        side="bottom"
      />
    </span>
  );
}

/** How many threads want the user besides the one in front of them; jumps to the next. */
function AttentionJumpButton() {
  const gt = useGT();
  const shells = useQuietThreadShells();
  const layout = useThreadPanesStore((state) => state.layout);
  const seenAtByKey = useThreadPanesStore((state) => state.seenAtByKey);
  const focusedKey = (() => {
    const tab = activeTab(focusedPane(layout));
    return tab === null ? null : paneTabKey(tab);
  })();
  let count = 0;
  for (const shell of shells) {
    if (shell.archivedAt != null || shell.deletedAt != null) continue;
    const key = paneTabKey({
      kind: "server",
      threadRef: { environmentId: shell.environmentId, threadId: shell.id },
    });
    if (key === focusedKey) continue;
    const inPane = findTab(layout, key) !== null;
    if (resolvePaneAttention(shell, inPane ? seenAtByKey[key] : undefined, false) !== null) {
      count += 1;
    }
  }
  if (count === 0) return null;
  return (
    <PaneActionButton
      command="pane.jumpToAttention"
      label={gt`Go to the next thread that needs you`}
      onClick={jumpToAttention}
    >
      <BellDotIcon />
      <span className="tabular-nums">{count}</span>
    </PaneActionButton>
  );
}

const KEYBOARD_RATIO_STEP = 0.05;

/** The seam between a split's two sides: drag or use arrow keys to resize, double-click to even. */
function SplitHandle({
  gridRef,
  path,
  dir,
  ratio,
  rect,
}: {
  gridRef: React.RefObject<HTMLDivElement | null>;
  path: SplitPath;
  dir: SplitDirection;
  ratio: number;
  rect: PaneRect;
}) {
  const gt = useGT();
  const setRatio = (next: number) => commitLayout(setSplitRatio(readLayout(), path, next));
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const grid = gridRef.current;
    if (grid === null || event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    const box = grid.getBoundingClientRect();
    const onMove = (move: PointerEvent) => {
      const next =
        dir === "row"
          ? ((move.clientX - box.left) / box.width - rect.x) / rect.w
          : ((move.clientY - box.top) / box.height - rect.y) / rect.h;
      setRatio(next);
    };
    const onUp = () => {
      handle.removeEventListener("pointermove", onMove);
      handle.removeEventListener("pointerup", onUp);
      handle.removeEventListener("pointercancel", onUp);
    };
    handle.addEventListener("pointermove", onMove);
    handle.addEventListener("pointerup", onUp);
    handle.addEventListener("pointercancel", onUp);
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const back = dir === "row" ? "ArrowLeft" : "ArrowUp";
    const forward = dir === "row" ? "ArrowRight" : "ArrowDown";
    if (event.key !== back && event.key !== forward) return;
    event.preventDefault();
    setRatio(ratio + (event.key === forward ? KEYBOARD_RATIO_STEP : -KEYBOARD_RATIO_STEP));
  };
  const seam =
    dir === "row"
      ? { x: rect.x + rect.w * ratio, y: rect.y, w: 0, h: rect.h }
      : { x: rect.x, y: rect.y + rect.h * ratio, w: rect.w, h: 0 };
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={dir === "row" ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(ratio * 100)}
      aria-valuemin={15}
      aria-valuemax={85}
      aria-label={gt`Resize panes`}
      className={cn(
        "group/seam absolute z-50 flex touch-none items-center justify-center outline-none @max-[52rem]:hidden",
        dir === "row"
          ? "top-(--pane-y) left-(--pane-x) h-(--pane-h) w-2 -translate-x-1/2 cursor-col-resize"
          : "top-(--pane-y) left-(--pane-x) h-2 w-(--pane-w) -translate-y-1/2 cursor-row-resize",
      )}
      style={rectStyle(seam)}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setRatio(0.5)}
    >
      <div
        className={cn(
          "bg-border group-hover/seam:bg-primary/60 group-focus-visible/seam:bg-primary",
          dir === "row" ? "h-full w-px" : "h-px w-full",
        )}
      />
    </div>
  );
}
