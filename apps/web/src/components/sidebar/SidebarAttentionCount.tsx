import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  summarizeThreadAttention,
  THREAD_ATTENTION_BUCKETS,
  type ThreadAttentionBucket,
} from "@t3tools/client-runtime/state/thread-attention";
import { isListedThreadLineage } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { memo, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { useServerConfigs } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { SidebarThreadSummary } from "../../types";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";
import {
  resolveSidebarThreadStatus,
  resolveThreadStatusPresentation,
  ThreadTopStatusLabel,
  TopStatusIcon,
} from "./SidebarThreadRow";

// The sidebar's own rows (quiet, so streaming never touches this), minus subagents. `now` only
// decides whether a snooze is still on; a snooze ending by itself shows at the next row update.
const attentionAtom = Atom.make((get) =>
  summarizeThreadAttention(
    get(environmentThreadShells.navigationThreadShellsAtom).filter((thread) =>
      isListedThreadLineage(thread.lineage),
    ),
    new Date().toISOString(),
  ),
);

/** Each counted thread's bucket by scoped key, so a Space can sum its own threads by the same rule. */
export const threadBucketByKeyAtom = Atom.make((get) => {
  const summary = get(attentionAtom);
  const byKey = new Map<string, ThreadAttentionBucket>();
  for (const bucket of THREAD_ATTENTION_BUCKETS) {
    for (const thread of summary[bucket]) {
      byKey.set(scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)), bucket);
    }
  }
  return byKey;
});

/** Thread keys that need you, by the footer's rule, for the Space pips to share. */
export const needsYouThreadKeysAtom = Atom.make(
  (get) =>
    new Set(
      get(attentionAtom).needsYou.map((thread) =>
        scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      ),
    ),
);

export type AttentionCounts = { readonly [Bucket in ThreadAttentionBucket]: number };

const sameAttentionCounts = (a: AttentionCounts, b: AttentionCounts) =>
  THREAD_ATTENTION_BUCKETS.every((bucket) => a[bucket] === b[bucket]);

// The chip re-renders only when a number changes.
const countsAtom = Atom.make((get): AttentionCounts => {
  const summary = get(attentionAtom);
  return {
    needsYou: summary.needsYou.length,
    done: summary.done.length,
    working: summary.working.length,
    waiting: summary.waiting.length,
  };
}).pipe(Atom.withEquality(sameAttentionCounts));

const capped = (count: number) => (count > 99 ? "99+" : String(count));

/**
 * Footer chip with how many threads work, need you, or finished unread, across every connected
 * machine. Running threads in a group stay in the group, so this is the overview. Agents read the
 * same numbers with the `t3_thread_attention` MCP tool. `leading` (the fork's update shield) sits
 * inside the same chip, split off by a hairline; `alarm` gives the chip a red rim.
 */
export const SidebarAttentionCount = memo(function SidebarAttentionCount(props: {
  readonly leading?: ReactNode;
  readonly alarm?: boolean;
}) {
  const gt = useGT();
  const counts = useAtomValue(countsAtom);
  const label = attentionCountsLabel(gt, counts);
  // The environment filter narrows the thread list, not this count: it is the whole fleet's momentum.
  const scope = gt`Counts every machine, even when the sidebar is filtered.`;
  return (
    <SidebarMenuItem data-sidebar-attention="" className="ms-auto shrink-0">
      <div
        className={cn(
          "flex items-center gap-0.5 overflow-hidden rounded-full border ps-0.5",
          props.alarm ? "border-destructive/60" : "border-sidebar-border",
        )}
      >
        {props.leading ? (
          <>
            {props.leading}
            <span aria-hidden className="h-3.5 w-px bg-sidebar-border" />
          </>
        ) : null}
        <Popover>
          <SharedTooltipTrigger
            render={
              <PopoverTrigger
                render={
                  // A plain button so the chip stays narrow enough for one footer row; the icons
                  // and colors are the thread rows'.
                  <button
                    type="button"
                    aria-label={label}
                    className="inline-flex h-6 cursor-pointer items-center rounded-full px-1.5 text-xs text-sidebar-foreground outline-hidden ring-ring hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset"
                  />
                }
              />
            }
            label={`${label}. ${scope}`}
          >
            <AttentionCountItems counts={counts} />
          </SharedTooltipTrigger>
          <PopoverPopup side="top" align="end" padding="compact" width="md">
            <AttentionList />
          </PopoverPopup>
        </Popover>
      </div>
    </SidebarMenuItem>
  );
});

/** "2 working, 1 waiting, …" for the chip's label; shared with the Space summary. */
export function attentionCountsLabel(gt: ReturnType<typeof useGT>, counts: AttentionCounts) {
  return gt`${{ working: counts.working }} working, ${{ waiting: counts.waiting }} waiting, ${{ needsYou: counts.needsYou }} need you, ${{ done: counts.done }} done`;
}

/**
 * The counts in row order: working (kept at zero, greyed, so an idle fleet reads as idle), then
 * waiting, needs you and done when there are any. Each uses its thread row's icon and color.
 */
export function AttentionCountItems(props: { readonly counts: AttentionCounts }) {
  const { counts } = props;
  return (
    <span className="flex items-center gap-1 tabular-nums">
      <AttentionCountItem status="working" count={counts.working} muted={counts.working === 0} />
      {counts.waiting > 0 ? <AttentionCountItem status="waiting" count={counts.waiting} /> : null}
      {counts.needsYou > 0 ? <AttentionCountItem status="action" count={counts.needsYou} /> : null}
      {counts.done > 0 ? <AttentionCountItem status="ready" count={counts.done} /> : null}
    </span>
  );
}

/**
 * One count with the icon and color a thread row shows for `status` (`ready` reads as unread Done),
 * so the chip can't drift from the rows. The icon is static: no spin repainting every frame.
 */
function AttentionCountItem(props: {
  status: "working" | "waiting" | "action" | "ready";
  count: number;
  muted?: boolean;
}) {
  const gt = useGT();
  const presentation = resolveThreadStatusPresentation(gt, {
    status: props.status,
    goal: false,
    woke: false,
    unread: true,
  });
  if (presentation === null) return null;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5",
        props.muted ? "text-muted-foreground" : presentation.className,
      )}
    >
      <TopStatusIcon icon={presentation.icon} />
      {capped(props.count)}
    </span>
  );
}

/** Needs you first, then unread results, then running work; newest activity first in each. */
function AttentionList() {
  const summary = useAtomValue(attentionAtom);
  const sections = [
    { bucket: "needsYou", title: <T>Needs you</T>, threads: summary.needsYou },
    { bucket: "done", title: <T>Done, unread</T>, threads: summary.done },
    { bucket: "working", title: <T>Working</T>, threads: summary.working },
    { bucket: "waiting", title: <T>Waiting</T>, threads: summary.waiting },
  ] as const;
  if (sections.every((section) => section.threads.length === 0)) {
    return (
      <p className="text-xs text-muted-foreground">
        <T>No agent is working, and nothing waits on you.</T>
      </p>
    );
  }
  return (
    <div className="flex max-h-96 flex-col gap-2 overflow-y-auto">
      {sections.map((section) =>
        section.threads.length === 0 ? null : (
          <section key={section.bucket}>
            <p className="px-1 text-xs font-medium text-muted-foreground">
              {section.title} · {section.threads.length}
            </p>
            <ul className="mt-0.5 flex flex-col">
              {section.threads
                .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
                .map((thread) => (
                  <AttentionRow key={`${thread.environmentId}:${thread.id}`} thread={thread} />
                ))}
            </ul>
          </section>
        ),
      )}
    </div>
  );
}

function AttentionRow(props: { readonly thread: SidebarThreadSummary }) {
  const { thread } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const configs = useServerConfigs();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const { status, topStatus } = resolveSidebarThreadStatus(
    thread,
    thread.lastVisitedAt ?? undefined,
    null,
    gt,
  );
  // The machine name matters only when more than one is connected.
  const machine = configs.size > 1 ? configs.get(thread.environmentId)?.environment.label : null;
  return (
    <li>
      <PopoverClose
        render={
          <button
            type="button"
            className="flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1 py-1 text-start text-xs hover:bg-accent"
            onClick={() => {
              if (isMobile) setOpenMobile(false);
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams({
                  environmentId: thread.environmentId,
                  threadId: thread.id,
                }),
              });
            }}
          />
        }
      >
        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
        {machine ? (
          <span className="shrink-0 truncate text-2xs text-muted-foreground">{machine}</span>
        ) : null}
        {topStatus ? (
          <span className="shrink-0 text-2xs">
            <ThreadTopStatusLabel topStatus={topStatus} status={status} thread={thread} />
          </span>
        ) : null}
      </PopoverClose>
    </li>
  );
}
