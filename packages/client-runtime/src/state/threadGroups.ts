import { resolveSidebarRowLayout, type SidebarRowLayout } from "../threadRowLayout.ts";
import {
  isListedThreadLineage,
  threadStarterId,
  type ProjectIconColor,
  type ThreadGroup,
} from "@t3tools/contracts";
import {
  legacyThreadPullRequestKey,
  resolveThreadCurrentPullRequestLink,
  threadPullRequestKeyOf,
  visibleThreadPullRequests,
} from "../threadPullRequests.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import type { ThreadListSection } from "./threadList.ts";
import {
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";

type Grouped = { readonly group?: ThreadGroup | null | undefined };

export function threadGroupIcons(threads: readonly Listed[]) {
  const icons = new Map<string, NonNullable<ThreadGroup["icon"]>>();
  for (const { group, archivedAt } of threads) {
    if (archivedAt === null && group?.icon && !icons.has(group.id)) icons.set(group.id, group.icon);
  }
  return icons;
}

export function threadGroups<T extends Grouped>(threads: readonly T[]) {
  const groups = new Map<string, T[]>();
  for (const thread of threads) {
    if (!thread.group) continue;
    const members = groups.get(thread.group.id);
    if (members) members.push(thread);
    else groups.set(thread.group.id, [thread]);
  }
  return groups;
}

// Each block takes its highest member's position in the shelf order. With `groupsFirst`, the
// blocks keep that order but list before every ungrouped thread. Pinned keeps the order of its
// pins, and Settled the order it pages in, so neither asks for it.
export function adjacentGroupMembers<T extends Grouped>(
  threads: readonly T[],
  groupsFirst = false,
): readonly T[] {
  const groups = threadGroups(threads);
  if (groups.size === 0) return threads;
  if (groupsFirst)
    return [...groups.values()].flat().concat(threads.filter((thread) => !thread.group));
  const result: T[] = [];
  for (const thread of threads) {
    if (!thread.group) result.push(thread);
    else {
      const members = groups.get(thread.group.id);
      if (members) result.push(...members);
      groups.delete(thread.group.id);
    }
  }
  return result;
}

type Nestable = Grouped &
  Pick<EnvironmentThreadShell, "environmentId" | "id" | "lineage" | "launchedBy">;

export interface ThreadNesting<T> {
  /** The input order, with each starter's nested threads moved right after it. */
  readonly threads: readonly T[];
  /** A starter's nested threads at every depth, in list order. */
  readonly childrenOf: ReadonlyMap<T, readonly T[]>;
  /** A nested thread's starter: its topmost listed ancestor in the same block. */
  readonly starterOf: ReadonlyMap<T, T>;
}

const NO_CHILDREN: ReadonlyMap<never, never> = new Map<never, never>();
// Starter chains are short; a longer walk is a loop in stale data.
const MAX_ANCESTOR_WALK = 64;

// A listed thread's starter, or for a subagent or side chat its parent, so a walk passes through.
const upFrom = (thread: Nestable) =>
  threadStarterId(thread) ??
  (isListedThreadLineage(thread.lineage) ? null : thread.lineage.parentThreadId);

/**
 * Nests each grouped thread one level deep under its nearest ancestor in `threads`, one section's
 * list, that shares its group; a starter outside it leaves its threads flat. `lookup` finds
 * ancestors the list leaves out, such as a subagent that launched the thread.
 */
export function nestThreadGroupMembers<T extends Nestable>(
  threads: readonly T[],
  lookup?: (environmentId: T["environmentId"], threadId: T["id"]) => Nestable | undefined,
): ThreadNesting<T> {
  const flat = { threads, childrenOf: NO_CHILDREN, starterOf: NO_CHILDREN };
  if (!threads.some((thread) => thread.group && upFrom(thread) !== null)) return flat;
  const keyOf = (environmentId: string, id: string) => `${environmentId}\u0000${id}`;
  const listed = new Map(threads.map((thread) => [keyOf(thread.environmentId, thread.id), thread]));
  const parentOf = new Map<T, T>();
  for (const thread of threads) {
    const groupId = thread.group?.id;
    if (groupId === undefined) continue;
    let next = upFrom(thread);
    for (let hops = 0; next !== null && hops < MAX_ANCESTOR_WALK; hops++) {
      const inList = listed.get(keyOf(thread.environmentId, next));
      if (inList !== undefined) {
        if (inList !== thread && inList.group?.id === groupId) parentOf.set(thread, inList);
        break;
      }
      const between = lookup?.(thread.environmentId, next);
      // A listed thread of another group between them breaks the chain, as one in the list does.
      if (
        between === undefined ||
        (isListedThreadLineage(between.lineage) && between.group?.id !== groupId)
      )
        break;
      next = upFrom(between);
    }
  }
  if (parentOf.size === 0) return flat;
  const roots = new Map<T, T>();
  const rootOf = (thread: T): T => {
    const path = [thread];
    let top = thread;
    for (let parent = parentOf.get(top); parent !== undefined; parent = parentOf.get(top)) {
      const known = roots.get(parent);
      if (known !== undefined) {
        top = known;
        break;
      }
      // A loop in stale data nests its members under the first one reached.
      if (path.includes(parent)) break;
      path.push(parent);
      top = parent;
    }
    for (const member of path) roots.set(member, top);
    return top;
  };
  const starterOf = new Map<T, T>();
  const childrenOf = new Map<T, T[]>();
  for (const thread of threads) {
    if (!parentOf.has(thread)) continue;
    const starter = roots.get(thread) ?? rootOf(thread);
    if (starter === thread) continue;
    starterOf.set(thread, starter);
    const children = childrenOf.get(starter);
    if (children) children.push(thread);
    else childrenOf.set(starter, [thread]);
  }
  if (starterOf.size === 0) return flat;
  const ordered: T[] = [];
  for (const thread of threads) {
    if (starterOf.has(thread)) continue;
    ordered.push(thread);
    const children = childrenOf.get(thread);
    if (children) ordered.push(...children);
  }
  return { threads: ordered, childrenOf, starterOf };
}

// Busy, or blocked on the user. "waiting" is left out: an idle provider session reads as it
// long after its turn ends. A closed starter still shows the most urgent status it hides.
const KEEPS_NEST_OPEN: ReadonlySet<ThreadListStatus> = new Set([
  "approval",
  "input",
  "action",
  "request",
  "preparing",
  "working",
]);

/**
 * Whether a starter hides its nested threads. A saved choice (`open:<key>` or `closed:<key>`)
 * wins; otherwise it stays open while a nested thread works or needs the user.
 */
export function threadNestCollapsed(
  starterKey: string,
  children: readonly ThreadListRowStatusInput[],
  saved: ReadonlySet<string>,
) {
  if (saved.has(`open:${starterKey}`)) return false;
  if (saved.has(`closed:${starterKey}`)) return true;
  return !children.some((child) => KEEPS_NEST_OPEN.has(resolveThreadListRowStatus(child)));
}

const MAX_SAVED_NESTS = 200;

/** Saves the choice to open or close a starter. Ids the list does not show stay; the cap bounds storage. */
export function saveThreadNestChoice(
  saved: readonly string[],
  starterKey: string,
  collapse: boolean,
) {
  return [
    ...saved.filter((entry) => entry !== `open:${starterKey}` && entry !== `closed:${starterKey}`),
    `${collapse ? "closed" : "open"}:${starterKey}`,
  ].slice(-MAX_SAVED_NESTS);
}

// A pinned member keeps the whole group in Pinned. Snoozed and settled members are not passed in:
// those decisions stay per thread.
export function placePinnedGroups<T extends Grouped>(pinned: T[], active: T[]) {
  const pinnedGroups = new Set<string>();
  for (const thread of pinned) if (thread.group) pinnedGroups.add(thread.group.id);
  if (pinnedGroups.size === 0) return;
  const stay: T[] = [];
  for (const thread of active.splice(0)) {
    (thread.group && pinnedGroups.has(thread.group.id) ? pinned : stay).push(thread);
  }
  active.push(...stay);
}

type GroupMember = Pick<
  EnvironmentThreadShell,
  | "environmentId"
  | "projectId"
  | "modelSelection"
  | "pullRequests"
  | "linkedPullRequest"
  | "branchPullRequest"
>;

function pullRequestIdentity(thread: GroupMember) {
  // Every shown link counts: a row with a second pull request shows a badge its sibling does not.
  if (thread.pullRequests && resolveThreadCurrentPullRequestLink(thread.pullRequests)) {
    return visibleThreadPullRequests(thread.pullRequests)
      .map(threadPullRequestKeyOf)
      .sort()
      .join("\n");
  }
  const legacy = thread.linkedPullRequest ?? thread.branchPullRequest;
  return legacy ? threadPullRequestKeyOf(legacyThreadPullRequestKey(legacy)) : null;
}

/** The traits that differ between the members of a group. Mobile rows show only these. */
export interface GroupDifferences {
  readonly environment: boolean;
  readonly model: boolean;
  readonly pullRequest: boolean;
  readonly project: boolean;
  /** Two or more traits differ, so they take a line under the title. */
  readonly multiline: boolean;
  readonly layout: SidebarRowLayout;
}

// One shared object for each combination, so a row re-renders only when its traits change.
const DIFFERENCES: readonly GroupDifferences[] = Array.from({ length: 16 }, (_, mask) => {
  const [environment, model, pullRequest, project] = [1, 2, 4, 8].map((bit) => (mask & bit) !== 0);
  const multiline = Number(environment) + Number(model) + Number(pullRequest) > 1;
  const top = [
    ...(project ? ["projectIcon"] : []),
    "title",
    ...(pullRequest ? ["pullRequest"] : []),
  ];
  const detail = [...(environment ? ["environment:wide"] : []), ...(model ? ["agents"] : [])];
  return {
    environment: environment!,
    model: model!,
    pullRequest: pullRequest!,
    project: project!,
    multiline,
    // An item takes its first place, so a trait placed above is not hidden.
    layout: resolveSidebarRowLayout({
      top: multiline ? top : [...top, ...detail],
      bottom: multiline ? detail : [],
      keep: multiline ? ["bottom"] : [],
      hidden: [
        "projectIcon",
        "projectName",
        "environment",
        "branch",
        "terminals",
        "subagents",
        "pullRequest",
        "issues",
        "agents",
        "time",
      ],
    }),
  };
});

function groupDifferences<T extends GroupMember>(
  members: readonly T[],
  projectKey: (thread: T) => string,
): GroupDifferences {
  const first = members[0]!;
  const pullRequest = pullRequestIdentity(first);
  const differs = (same: (thread: T) => boolean) => members.some((thread) => !same(thread));
  return DIFFERENCES[
    (differs((t) => t.environmentId === first.environmentId) ? 1 : 0) |
      (differs(
        (t) =>
          t.modelSelection.model === first.modelSelection.model &&
          t.modelSelection.instanceId === first.modelSelection.instanceId,
      )
        ? 2
        : 0) |
      (differs((t) => pullRequestIdentity(t) === pullRequest) ? 4 : 0) |
      (differs((t) => projectKey(t) === projectKey(first)) ? 8 : 0)
  ]!;
}

export interface ThreadGroupRow {
  /** The group name and member count, on the first row of the group only. */
  readonly heading: string | null;
  readonly differences: GroupDifferences;
  readonly color: ProjectIconColor | undefined;
}

export function groupRowsEqual(a: ThreadGroupRow | undefined, b: ThreadGroupRow | undefined) {
  return (
    a === b ||
    (a?.heading === b?.heading && a?.differences === b?.differences && a?.color === b?.color)
  );
}

// Native virtual lists render a heading with the first row so that shelf offsets
// and swipe targets still refer to individual threads. `loaded` is every loaded thread of the
// shelf when `threads` is one page of it: a group with members below the page counts as "3+".
export function threadGroupRows(
  threads: readonly EnvironmentThreadShell[],
  icons: ReturnType<typeof threadGroupIcons>,
  loaded: readonly EnvironmentThreadShell[] = threads,
) {
  const rows = new Map<EnvironmentThreadShell, ThreadGroupRow>();
  const loadedGroups = loaded === threads ? null : threadGroups(loaded);
  for (const [id, members] of threadGroups(threads)) {
    const icon = icons.get(id);
    const differences = groupDifferences(members, (t) => `${t.environmentId}:${t.projectId}`);
    const more = (loadedGroups?.get(id)?.length ?? 0) > members.length ? "+" : "";
    for (const thread of members) {
      rows.set(thread, {
        heading:
          thread === members[0] ? `${thread.group!.name}  ·  ${members.length}${more}` : null,
        differences,
        color: icon && icon.kind !== "emoji" ? icon.color : undefined,
      });
    }
  }
  return rows;
}

export function threadGroupPullRequestCount(members: readonly GroupMember[]) {
  // A fork keeps its source's pull requests, so count each one once.
  const keys = new Set<string>();
  for (const thread of members) {
    const visible = visibleThreadPullRequests(thread.pullRequests);
    for (const link of visible) keys.add(threadPullRequestKeyOf(link));
    const legacy = thread.linkedPullRequest ?? thread.branchPullRequest;
    if (visible.length === 0 && legacy) {
      keys.add(threadPullRequestKeyOf(legacyThreadPullRequestKey(legacy)));
    }
  }
  return keys.size;
}

// Snoozed and Settled hold threads set aside, so their groups start collapsed.
const threadGroupStartsCollapsed = (section: ThreadListSection) =>
  section === "snoozed" || section === "settled";

// A saved key is a group toggled away from how its section starts. Pinned and Active cannot
// list the same group together, so sharing the bare group id preserves the state across
// pin/unpin. Parked shelves keep section-scoped keys so toggling there never collapses or
// expands the same group above.
function threadGroupCollapseKey(section: ThreadListSection, groupId: string) {
  return threadGroupStartsCollapsed(section) ? `${section}:${groupId}` : groupId;
}

export function threadGroupCollapsed(
  section: ThreadListSection,
  groupId: string,
  toggled: ReadonlySet<string> | undefined,
) {
  return (
    (toggled?.has(threadGroupCollapseKey(section, groupId)) ?? false) !==
    threadGroupStartsCollapsed(section)
  );
}

const MAX_TOGGLED_THREAD_GROUPS = 200;

/** Flips a group's saved toggle. Ids the list does not show stay saved; the cap bounds storage. */
export function toggleThreadGroupCollapse(
  toggled: readonly string[],
  section: ThreadListSection,
  groupId: string,
): string[] {
  const key = threadGroupCollapseKey(section, groupId);
  return toggled.includes(key)
    ? toggled.filter((id) => id !== key)
    : [...toggled, key].slice(-MAX_TOGGLED_THREAD_GROUPS);
}

type Listed = Grouped & {
  readonly archivedAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
};

/**
 * The groups a thread can join: one per id among the unarchived `threads`, by name. A group
 * whose members have all settled is left out; reopen it to add threads again.
 */
function listedThreadGroups(threads: readonly Listed[]): ThreadGroup[] {
  // A member that joined from an older client may lack the icon.
  return [...threadGroups(threads.filter((thread) => thread.archivedAt === null)).values()]
    .filter((members) => members.some((thread) => thread.settledOverride !== "settled"))
    .map((members) => (members.find((thread) => thread.group?.icon) ?? members[0]!).group!)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * `listedThreadGroups` that returns the previous array while the groups and their names stay
 * the same, so list rows that take it re-render only when a group changes.
 */
export function createListedThreadGroupsCache() {
  let previous: ThreadGroup[] = [];
  let previousKey = "";
  return (threads: readonly Listed[]) => {
    const groups = listedThreadGroups(threads);
    const key = groups
      .map((group) => `${group.id}\u0000${group.name}\u0000${JSON.stringify(group.icon ?? null)}`)
      .join("\n");
    if (key !== previousKey) {
      previous = groups;
      previousKey = key;
    }
    return previous;
  };
}

/** A rename or ungroup covers every member, including threads a filter hides. */
export function threadGroupEditTargets<T extends Listed>(
  threads: readonly T[],
  groupId: string,
): T[] {
  return threads.filter((thread) => thread.group?.id === groupId && thread.archivedAt === null);
}

/** A typed group name the contract accepts, or null when nothing is left. */
export function threadGroupName(raw: string) {
  const name = raw
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, 80)
    .trim();
  return name.length > 0 ? name : null;
}
