import type { SidebarSpace, SidebarSpaceId, SidebarSpaces } from "@t3tools/contracts";

/**
 * Pure rules for sidebar Spaces. Every function returns the same object when nothing changes,
 * so callers can skip a settings write.
 *
 * Precedence for a thread: its own override, then its parent's Space, then its project's default
 * Space, then the Inbox (`null`).
 */

/** What the sidebar shows: one Space, the Inbox, or everything with Spaces ignored. */
export type SpaceView = SidebarSpaceId | "inbox" | "all";

export const SPACE_COLORS = [
  "blue",
  "violet",
  "pink",
  "red",
  "orange",
  "yellow",
  "green",
  "gray",
] as const;
export type SpaceColor = (typeof SPACE_COLORS)[number];

export function spaceColor(color: string): SpaceColor {
  return SPACE_COLORS.find((candidate) => candidate === color) ?? SPACE_COLORS[0];
}

export interface SpaceThread {
  /** Scoped thread key (`environmentId:threadId`). */
  readonly key: string;
  /** Logical sidebar project key, or null for a thread with no loaded project. */
  readonly projectKey: string | null;
  readonly parent?: SpaceThread | null;
}

function spaceExists(state: SidebarSpaces, id: SidebarSpaceId): boolean {
  return state.spaces.some((space) => space.id === id);
}

/** Where the thread lives when it has no override of its own. */
function inheritedSpace(state: SidebarSpaces, thread: SpaceThread): SidebarSpaceId | null {
  if (thread.parent) return resolveThreadSpace(state, thread.parent);
  const fallback =
    thread.projectKey === null ? undefined : state.projectDefaults[thread.projectKey];
  return fallback !== undefined && spaceExists(state, fallback) ? fallback : null;
}

export function resolveThreadSpace(
  state: SidebarSpaces,
  thread: SpaceThread,
): SidebarSpaceId | null {
  if (Object.hasOwn(state.threadOverrides, thread.key)) {
    const override = state.threadOverrides[thread.key] ?? null;
    if (override === null || spaceExists(state, override)) return override;
  }
  return inheritedSpace(state, thread);
}

export function threadInView(state: SidebarSpaces, view: SpaceView, thread: SpaceThread): boolean {
  if (view === "all" || state.spaces.length === 0) return true;
  return resolveThreadSpace(state, thread) === (view === "inbox" ? null : view);
}

/**
 * Places a thread. An explicit target is always stored, even when it matches the project
 * default, so a later default change never drags the thread along. "inherit" clears it.
 */
export function moveThreadToSpace(
  state: SidebarSpaces,
  thread: SpaceThread,
  target: SidebarSpaceId | null | "inherit",
): SidebarSpaces {
  const hasOverride = Object.hasOwn(state.threadOverrides, thread.key);
  if (target === "inherit") {
    if (!hasOverride) return state;
    const { [thread.key]: _removed, ...threadOverrides } = state.threadOverrides;
    return { ...state, threadOverrides };
  }
  if (hasOverride && state.threadOverrides[thread.key] === target) return state;
  return { ...state, threadOverrides: { ...state.threadOverrides, [thread.key]: target } };
}

/** A new thread is pinned to the view it was started from. With Spaces ignored it follows its project. */
export function placeNewThread(
  state: SidebarSpaces,
  view: SpaceView,
  thread: SpaceThread,
): SidebarSpaces {
  if (view === "all" || state.spaces.length === 0) return state;
  return moveThreadToSpace(state, thread, view === "inbox" ? null : view);
}

export function createSpace(
  state: SidebarSpaces,
  input: { readonly id: SidebarSpaceId; readonly name: string; readonly color?: string },
): SidebarSpaces {
  const space: SidebarSpace = {
    id: input.id,
    name: input.name,
    color: input.color ?? SPACE_COLORS[state.spaces.length % SPACE_COLORS.length]!,
    projectKeys: [],
  };
  return { ...state, spaces: [...state.spaces, space] };
}

export function updateSpace(
  state: SidebarSpaces,
  id: SidebarSpaceId,
  patch: Partial<Pick<SidebarSpace, "name" | "color">>,
): SidebarSpaces {
  return {
    ...state,
    spaces: state.spaces.map((space) => (space.id === id ? { ...space, ...patch } : space)),
  };
}

/** Each project with a membership keeps exactly one default, the first Space that holds it. */
function repairProjectDefault(state: SidebarSpaces, projectKey: string): SidebarSpaces {
  const current = state.projectDefaults[projectKey];
  const holders = state.spaces.filter((space) => space.projectKeys.includes(projectKey));
  if (current !== undefined && holders.some((space) => space.id === current)) return state;
  const { [projectKey]: _removed, ...projectDefaults } = state.projectDefaults;
  const next = holders[0];
  return {
    ...state,
    projectDefaults:
      next === undefined ? projectDefaults : { ...projectDefaults, [projectKey]: next.id },
  };
}

export function setProjectInSpace(
  state: SidebarSpaces,
  id: SidebarSpaceId,
  projectKey: string,
  member: boolean,
): SidebarSpaces {
  const space = state.spaces.find((candidate) => candidate.id === id);
  if (!space || space.projectKeys.includes(projectKey) === member) return state;
  const projectKeys = member
    ? [...space.projectKeys, projectKey]
    : space.projectKeys.filter((key) => key !== projectKey);
  return repairProjectDefault(
    {
      ...state,
      spaces: state.spaces.map((candidate) =>
        candidate.id === id ? { ...candidate, projectKeys } : candidate,
      ),
    },
    projectKey,
  );
}

export function setProjectDefaultSpace(
  state: SidebarSpaces,
  projectKey: string,
  id: SidebarSpaceId,
): SidebarSpaces {
  if (!spaceExists(state, id)) return state;
  const withMember = setProjectInSpace(state, id, projectKey, true);
  if (withMember.projectDefaults[projectKey] === id) return withMember;
  return { ...withMember, projectDefaults: { ...withMember.projectDefaults, [projectKey]: id } };
}

/** What a delete removed, enough to put it back. */
export interface DeletedSpace {
  readonly space: SidebarSpace;
  /** The Spaces after it at delete time, so undoing several deletes in any order keeps the order. */
  readonly followingIds: readonly SidebarSpaceId[];
  readonly projectDefaults: Readonly<Record<string, SidebarSpaceId>>;
  readonly threadKeys: readonly string[];
}

/** Its threads fall back to their project's default Space or the Inbox. */
export function deleteSpace(
  state: SidebarSpaces,
  id: SidebarSpaceId,
): { readonly state: SidebarSpaces; readonly deleted: DeletedSpace | null } {
  const index = state.spaces.findIndex((space) => space.id === id);
  const space = state.spaces[index];
  if (space === undefined) return { state, deleted: null };
  const threadKeys = Object.keys(state.threadOverrides).filter(
    (key) => state.threadOverrides[key] === id,
  );
  const projectDefaults = Object.fromEntries(
    Object.entries(state.projectDefaults).filter(([, spaceId]) => spaceId === id),
  );
  let next: SidebarSpaces = {
    ...state,
    spaces: state.spaces.toSpliced(index, 1),
    projectDefaults: state.projectDefaults,
    threadOverrides: Object.fromEntries(
      Object.entries(state.threadOverrides).filter(([, spaceId]) => spaceId !== id),
    ),
  };
  for (const projectKey of Object.keys(projectDefaults)) {
    next = repairProjectDefault(next, projectKey);
  }
  const followingIds = state.spaces.slice(index + 1).map((candidate) => candidate.id);
  return { state: next, deleted: { space, followingIds, projectDefaults, threadKeys } };
}

/** Undo for `deleteSpace`. Threads moved by hand since then keep their new place. */
export function restoreSpace(state: SidebarSpaces, deleted: DeletedSpace): SidebarSpaces {
  if (spaceExists(state, deleted.space.id)) return state;
  const id = deleted.space.id;
  const next = state.spaces.findIndex((space) => deleted.followingIds.includes(space.id));
  return {
    ...state,
    spaces: state.spaces.toSpliced(next === -1 ? state.spaces.length : next, 0, deleted.space),
    projectDefaults: { ...state.projectDefaults, ...deleted.projectDefaults },
    threadOverrides: {
      ...state.threadOverrides,
      ...Object.fromEntries(
        deleted.threadKeys
          .filter((key) => !Object.hasOwn(state.threadOverrides, key))
          .map((key) => [key, id]),
      ),
    },
  };
}

/** A project as the sidebar groups it now: its logical key and its per-machine keys. */
export interface SpaceProjectGroup {
  readonly projectKey: string;
  readonly physicalKeys: readonly string[];
}

/**
 * Moves memberships and defaults to a project's new key when T3 re-keys it (git remote added,
 * grouping setting changed), matched by the per-machine keys stored in `projectRefs`.
 * Keys of projects that are not loaded stay. Returns `state` itself when nothing changes.
 */
export function reconcileProjectKeys(
  state: SidebarSpaces,
  groups: readonly SpaceProjectGroup[],
): SidebarSpaces {
  const groupByPhysicalKey = new Map(
    groups.flatMap((group) => group.physicalKeys.map((key) => [key, group] as const)),
  );
  const groupByKey = new Map(groups.map((group) => [group.projectKey, group]));
  const storedKeys = new Set([
    ...state.spaces.flatMap((space) => space.projectKeys),
    ...Object.keys(state.projectDefaults),
  ]);

  const renames = new Map<string, readonly string[]>();
  for (const key of storedKeys) {
    if (groupByKey.has(key)) continue;
    const targets = new Set(
      (state.projectRefs[key] ?? []).flatMap(
        (ref) => groupByPhysicalKey.get(ref)?.projectKey ?? [],
      ),
    );
    if (targets.size > 0) renames.set(key, [...targets]);
  }
  const rekey = (key: string) => renames.get(key) ?? [key];

  const projectDefaults: Record<string, SidebarSpaceId> = {};
  for (const [key, id] of Object.entries(state.projectDefaults)) {
    if (!renames.has(key)) projectDefaults[key] = id;
  }
  for (const [key, id] of Object.entries(state.projectDefaults)) {
    // A default the project already has under its new key wins over the moved one.
    for (const target of renames.get(key) ?? []) projectDefaults[target] ??= id;
  }

  const projectRefs: Record<string, readonly string[]> = {};
  for (const key of new Set([...storedKeys].flatMap(rekey))) {
    const known = renames.has(key) ? [] : (state.projectRefs[key] ?? []);
    const current = groupByKey.get(key)?.physicalKeys ?? [];
    const merged = [...new Set([...known, ...current])];
    if (merged.length > 0) projectRefs[key] = merged;
  }

  const spaces = state.spaces.map((space) => {
    if (!space.projectKeys.some((key) => renames.has(key))) return space;
    return { ...space, projectKeys: [...new Set(space.projectKeys.flatMap(rekey))] };
  });
  const changed =
    renames.size > 0 ||
    Object.keys(projectRefs).length !== Object.keys(state.projectRefs).length ||
    Object.entries(projectRefs).some(
      ([key, refs]) =>
        refs.length !== state.projectRefs[key]?.length ||
        refs.some((ref, index) => state.projectRefs[key]?.[index] !== ref),
    );
  if (!changed) return state;
  return { ...state, spaces, projectDefaults, projectRefs };
}

/** Inbox first, then each Space, wrapping. From "all" the first step lands on the Inbox or the last Space. */
export function cycleSpaceView(
  state: SidebarSpaces,
  view: SpaceView,
  direction: 1 | -1,
): SpaceView {
  const order: SpaceView[] = ["inbox", ...state.spaces.map((space) => space.id)];
  const index = order.indexOf(view === "all" ? "inbox" : view);
  if (view === "all" || index === -1) return direction === 1 ? "inbox" : order.at(-1)!;
  return order[(index + direction + order.length) % order.length]!;
}

/** The active view, falling back to the Inbox when its Space was deleted. */
export function resolveSpaceView(state: SidebarSpaces, view: SpaceView): SpaceView {
  if (view === "all" || view === "inbox") return view;
  return spaceExists(state, view) ? view : "inbox";
}
