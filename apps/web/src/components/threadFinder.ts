import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2ThreadPreview,
  ProjectId,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import {
  hasThreadFinderFilters,
  matchesThreadFinderFilters,
  type ThreadFinderFilterSubject,
  type ThreadFinderFilters,
} from "@t3tools/shared/threadFinderQuery";

/**
 * What the command palette's thread finder knows about a thread row: enough to
 * scope it to a project or Space and to apply typed filters, without the shell.
 */
export interface ThreadFinderFacts extends ThreadFinderFilterSubject {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly parentThreadId: ThreadId | null;
}

/**
 * Where Cmd+K looks by default. A predicate, not a project list, so a Space
 * (whose membership is per thread) can supply its own later.
 */
export interface ThreadFinderScope {
  readonly label: string;
  readonly includes: (thread: ThreadFinderFacts) => boolean;
  /** Narrows the server's message search before its hit limit; omit when the predicate can't be expressed as projects. */
  readonly projectIdsByEnvironment?: Readonly<Record<string, ReadonlyArray<ProjectId>>>;
}

/**
 * Keeps rows the scope includes and the filters pass. Rows that are not threads
 * (no facts) pass through, so actions and settings stay searchable.
 */
export function applyThreadFinder<T extends { readonly threadFinder?: ThreadFinderFacts }>(
  items: ReadonlyArray<T>,
  scope: ThreadFinderScope | null,
  filters: ThreadFinderFilters,
): T[] {
  const filtering = hasThreadFinderFilters(filters);
  if (scope === null && !filtering) return [...items];
  return items.filter((item) => {
    const facts = item.threadFinder;
    if (facts === undefined) return true;
    if (scope !== null && !scope.includes(facts)) return false;
    return !filtering || matchesThreadFinderFilters(facts, filters);
  });
}

/**
 * The finder scope for a project: its whole group, so the same repository on
 * every machine counts as one project. Null when the project is in no group.
 */
export function projectGroupScope(
  groups: ReadonlyArray<{
    readonly displayName: string;
    readonly memberProjectRefs: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
    }>;
  }>,
  project: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
): ThreadFinderScope | null {
  const group = groups.find((candidate) =>
    candidate.memberProjectRefs.some(
      (member) =>
        member.environmentId === project.environmentId && member.projectId === project.projectId,
    ),
  );
  if (group === undefined) return null;
  const memberKeys = new Set(
    group.memberProjectRefs.map((member) => `${member.environmentId}:${member.projectId}`),
  );
  const projectIdsByEnvironment: Record<string, ProjectId[]> = {};
  for (const member of group.memberProjectRefs) {
    (projectIdsByEnvironment[member.environmentId] ??= []).push(member.projectId);
  }
  return {
    label: group.displayName,
    includes: (thread) => memberKeys.has(`${thread.environmentId}:${thread.projectId}`),
    projectIdsByEnvironment,
  };
}

/** Rows in a project-scoped resume list: more than global recents, since they are all one project's. */
export const FINDER_SCOPED_RECENT_LIMIT = 30;
/** Rows a filter-only query (`is:working`, `pr:12`) lists. */
export const FINDER_FILTERED_LIMIT = 50;
/** Previews asked for per palette render: the server's per-request cap. */
const PREVIEW_ROW_LIMIT = 50;

interface PreviewableItem {
  readonly threadRef?: ScopedThreadRef;
  readonly threadContentMatch?: unknown;
  readonly matchHint?: unknown;
  readonly threadPreview?: OrchestrationV2ThreadPreview;
}

/** A row shows a preview only when nothing else, a message hit or a match hint, fills its second line. */
const wantsPreview = (
  item: PreviewableItem,
): item is PreviewableItem & { threadRef: ScopedThreadRef } =>
  item.threadRef !== undefined &&
  item.threadContentMatch === undefined &&
  item.matchHint === undefined;

/** The thread rows the palette is about to show that would show a preview. */
export function threadPreviewRefs(
  groups: ReadonlyArray<{ readonly items: ReadonlyArray<PreviewableItem> }>,
): ScopedThreadRef[] {
  return groups
    .flatMap((group) => group.items.filter(wantsPreview).map((item) => item.threadRef))
    .slice(0, PREVIEW_ROW_LIMIT);
}

/** Puts each fetched preview on its row. Rows are rebuilt each render anyway, so this keeps no cache. */
export function withThreadPreviews<
  I extends PreviewableItem,
  G extends { readonly items: ReadonlyArray<I> },
>(groups: ReadonlyArray<G>, previews: ReadonlyMap<string, OrchestrationV2ThreadPreview>): G[] {
  if (previews.size === 0) return [...groups];
  return groups.map((group) => ({
    ...group,
    items: group.items.map((item) => {
      const preview = wantsPreview(item)
        ? previews.get(scopedThreadKey(item.threadRef))
        : undefined;
      return preview === undefined ? item : { ...item, threadPreview: preview };
    }),
  }));
}
