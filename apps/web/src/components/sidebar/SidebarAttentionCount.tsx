import { useAtomValue } from "@effect/atom-react";
import {
  summarizeThreadAttention,
  type ThreadAttentionBucket,
} from "@t3tools/client-runtime/state/thread-attention";
import { isListedThreadLineage } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { memo } from "react";

import { cn } from "../../lib/utils";
import { useServerConfigs } from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { buildThreadRouteParams } from "../../threadRoutes";
import type { SidebarThreadSummary } from "../../types";
import { CircleCheckFilledIcon } from "../Icons";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";
import { resolveSidebarThreadStatus, ThreadTopStatusLabel } from "./SidebarThreadRow";

// The sidebar's own rows (quiet, so streaming never touches this), minus subagents.
const attentionAtom = Atom.make((get) =>
  summarizeThreadAttention(
    get(environmentThreadShells.navigationThreadShellsAtom).filter((thread) =>
      isListedThreadLineage(thread.lineage),
    ),
  ),
);

type Counts = { readonly [Bucket in ThreadAttentionBucket]: number };

// The chip re-renders only when a number changes.
const countsAtom = Atom.make((get): Counts => {
  const summary = get(attentionAtom);
  return {
    needsYou: summary.needsYou.length,
    done: summary.done.length,
    working: summary.working.length,
  };
}).pipe(
  Atom.withEquality(
    (a: Counts, b: Counts) =>
      a.needsYou === b.needsYou && a.done === b.done && a.working === b.working,
  ),
);

const capped = (count: number) => (count > 99 ? "99+" : String(count));

/**
 * Footer chip with how many threads work, need you, or finished unread, across every connected
 * machine. Running threads in a group stay in the group, so this is the overview. Agents read the
 * same numbers with the `t3_thread_attention` MCP tool.
 */
export const SidebarAttentionCount = memo(function SidebarAttentionCount() {
  const gt = useGT();
  const counts = useAtomValue(countsAtom);
  const label = gt`${{ working: counts.working }} working, ${{ needsYou: counts.needsYou }} need you, ${{ done: counts.done }} done`;
  return (
    <SidebarMenuItem
      data-sidebar-attention=""
      className="ms-auto min-w-0 shrink [[data-sidebar-update]+&]:ms-0"
    >
      <Popover>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={
                <SidebarMenuButton
                  type="button"
                  size="sm"
                  variant="outline"
                  aria-label={label}
                  className="w-auto"
                />
              }
            />
          }
          label={label}
        >
          <span className="flex items-center gap-1.5 tabular-nums">
            <span className="inline-flex items-center gap-1">
              <span
                aria-hidden
                className={cn(
                  "size-1.5 rounded-full",
                  counts.working > 0 ? "bg-info-foreground" : "bg-muted-foreground/50",
                )}
              />
              <span className={counts.working > 0 ? undefined : "text-muted-foreground"}>
                {capped(counts.working)}
              </span>
            </span>
            {counts.needsYou > 0 ? (
              <span className="inline-flex items-center gap-1 text-warning-foreground">
                <span aria-hidden className="size-1.5 rounded-full bg-warning-foreground" />
                {capped(counts.needsYou)}
              </span>
            ) : null}
            {counts.done > 0 ? (
              <span className="inline-flex items-center gap-1 text-success-foreground">
                <CircleCheckFilledIcon aria-hidden className="size-3.5 shrink-0" />
                {capped(counts.done)}
              </span>
            ) : null}
          </span>
        </SharedTooltipTrigger>
        <PopoverPopup side="top" align="end" padding="compact" width="md">
          <AttentionList />
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
});

/** Needs you first, then unread results, then running work; newest activity first in each. */
function AttentionList() {
  const summary = useAtomValue(attentionAtom);
  const sections = [
    { bucket: "needsYou", title: <T>Needs you</T>, threads: summary.needsYou },
    { bucket: "done", title: <T>Done, unread</T>, threads: summary.done },
    { bucket: "working", title: <T>Working</T>, threads: summary.working },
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
            <p className="px-1 text-2xs font-medium text-muted-foreground uppercase">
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
