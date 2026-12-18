import type {
  ProjectIconOverride,
  SidebarSpace,
  SidebarSpaceDeleted,
  SidebarSpaceId,
  SidebarSpaces,
  SidebarSpacesOperation,
  SidebarSpaceView,
} from "@t3tools/contracts";

/**
 * Pure Spaces rules for the server and for clients' pending changes. Each returns its input when
 * nothing changes. A thread lives in its override, else its parent's Space, else its project's
 * default Space, else the Inbox (`null`). Projects are stored by machine key, never by how a
 * device groups them, so devices with different grouping settings agree on the stored state.
 */

export type SpaceView = SidebarSpaceView;

// Hermes has no Array#toSpliced.
function spliced<T>(items: readonly T[], start: number, remove: number, ...insert: T[]): T[] {
  const copy = [...items];
  copy.splice(start, remove, ...insert);
  return copy;
}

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
  /** Machine keys of the sidebar project it is listed under; empty with no loaded project. */
  readonly projectKeys: readonly string[];
  readonly parent?: SpaceThread | null;
}

function spaceExists(state: SidebarSpaces, id: SidebarSpaceId): boolean {
  return state.spaces.some((space) => space.id === id);
}

/** Whether a sidebar project, given by its machine keys, is in the Space. */
export function projectInSpace(space: SidebarSpace, projectKeys: readonly string[]): boolean {
  return projectKeys.some((key) => space.projectKeys.includes(key));
}

/** A sidebar project's default Space: its machine keys' defaults, the first in order on a tie. */
export function projectDefaultSpace(
  state: SidebarSpaces,
  projectKeys: readonly string[],
): SidebarSpaceId | null {
  const defaults = new Set(projectKeys.map((key) => state.projectDefaults[key]));
  return state.spaces.find((space) => defaults.has(space.id))?.id ?? null;
}

/** Where the thread lives when it has no override of its own. */
function inheritedSpace(state: SidebarSpaces, thread: SpaceThread): SidebarSpaceId | null {
  if (thread.parent) return resolveThreadSpace(state, thread.parent);
  return projectDefaultSpace(state, thread.projectKeys);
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
  thread: { readonly key: string },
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
  thread: { readonly key: string },
): SidebarSpaces {
  if (view === "all" || state.spaces.length === 0) return state;
  return moveThreadToSpace(state, thread, view === "inbox" ? null : view);
}

export function createSpace(
  state: SidebarSpaces,
  input: {
    readonly id: SidebarSpaceId;
    readonly name: string;
    readonly color?: string | undefined;
    readonly icon?: ProjectIconOverride | undefined;
  },
): SidebarSpaces {
  if (spaceExists(state, input.id)) return state;
  const space: SidebarSpace = {
    id: input.id,
    name: input.name,
    color: input.color ?? SPACE_COLORS[state.spaces.length % SPACE_COLORS.length]!,
    ...(input.icon === undefined ? {} : { icon: input.icon }),
    projectKeys: [],
  };
  return { ...state, spaces: [...state.spaces, space] };
}

export function updateSpace(
  state: SidebarSpaces,
  id: SidebarSpaceId,
  patch: {
    readonly name?: string | undefined;
    readonly color?: string | undefined;
    /** Null removes the icon; undefined keeps it. */
    readonly icon?: ProjectIconOverride | null | undefined;
  },
): SidebarSpaces {
  const space = state.spaces.find((candidate) => candidate.id === id);
  if (space === undefined) return state;
  const name = patch.name ?? space.name;
  const color = patch.color ?? space.color;
  const icon = patch.icon === undefined ? space.icon : (patch.icon ?? undefined);
  if (
    name === space.name &&
    color === space.color &&
    JSON.stringify(icon) === JSON.stringify(space.icon)
  ) {
    return state;
  }
  const { icon: _previous, ...rest } = space;
  const updated: SidebarSpace = { ...rest, name, color, ...(icon === undefined ? {} : { icon }) };
  return {
    ...state,
    spaces: state.spaces.map((candidate) => (candidate.id === id ? updated : candidate)),
  };
}

/** Moves a Space to `index` in the order, clamped to the ends. */
export function reorderSpace(
  state: SidebarSpaces,
  id: SidebarSpaceId,
  index: number,
): SidebarSpaces {
  const from = state.spaces.findIndex((space) => space.id === id);
  if (from === -1) return state;
  const to = Math.max(0, Math.min(state.spaces.length - 1, Math.trunc(index)));
  if (to === from) return state;
  return { ...state, spaces: spliced(spliced(state.spaces, from, 1), to, 0, state.spaces[from]!) };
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

/** Adds or removes a sidebar project, all its machine keys together. */
export function setProjectInSpace(
  state: SidebarSpaces,
  id: SidebarSpaceId,
  projectKeys: readonly string[],
  member: boolean,
): SidebarSpaces {
  const space = state.spaces.find((candidate) => candidate.id === id);
  if (!space) return state;
  const changed = projectKeys.filter((key) => space.projectKeys.includes(key) !== member);
  if (changed.length === 0) return state;
  const nextKeys = member
    ? [...space.projectKeys, ...new Set(changed)]
    : space.projectKeys.filter((key) => !changed.includes(key));
  const next: SidebarSpaces = {
    ...state,
    spaces: state.spaces.map((candidate) =>
      candidate.id === id ? { ...candidate, projectKeys: nextKeys } : candidate,
    ),
  };
  return changed.reduce(repairProjectDefault, next);
}

export function setProjectDefaultSpace(
  state: SidebarSpaces,
  projectKeys: readonly string[],
  id: SidebarSpaceId,
): SidebarSpaces {
  if (!spaceExists(state, id)) return state;
  const withMember = setProjectInSpace(state, id, projectKeys, true);
  if (projectKeys.every((key) => withMember.projectDefaults[key] === id)) return withMember;
  return {
    ...withMember,
    projectDefaults: {
      ...withMember.projectDefaults,
      ...Object.fromEntries(projectKeys.map((key) => [key, id])),
    },
  };
}

export type DeletedSpace = SidebarSpaceDeleted;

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
    spaces: spliced(state.spaces, index, 1),
    projectDefaults: state.projectDefaults,
    threadOverrides: Object.fromEntries(
      Object.entries(state.threadOverrides).filter(([, spaceId]) => spaceId !== id),
    ),
  };
  for (const projectKey of Object.keys(projectDefaults)) {
    next = repairProjectDefault(next, projectKey);
  }
  const defaultsAfterDelete: Record<string, SidebarSpaceId> = {};
  for (const projectKey of Object.keys(projectDefaults)) {
    const after = next.projectDefaults[projectKey];
    if (after !== undefined) defaultsAfterDelete[projectKey] = after;
  }
  const followingIds = state.spaces.slice(index + 1).map((candidate) => candidate.id);
  return {
    state: next,
    deleted: { space, followingIds, projectDefaults, defaultsAfterDelete, threadKeys },
  };
}

/**
 * Undo for `deleteSpace`. Threads moved by hand since then keep their new place, and a project
 * whose default was picked again since then keeps it.
 */
export function restoreSpace(state: SidebarSpaces, deleted: DeletedSpace): SidebarSpaces {
  if (spaceExists(state, deleted.space.id)) return state;
  const id = deleted.space.id;
  const next = state.spaces.findIndex((space) => deleted.followingIds.includes(space.id));
  const restoredDefaults = Object.keys(deleted.projectDefaults).filter((projectKey) => {
    const current = state.projectDefaults[projectKey];
    return current === undefined || current === deleted.defaultsAfterDelete[projectKey];
  });
  return {
    ...state,
    spaces: spliced(state.spaces, next === -1 ? state.spaces.length : next, 0, deleted.space),
    projectDefaults: {
      ...state.projectDefaults,
      ...Object.fromEntries(restoredDefaults.map((projectKey) => [projectKey, id])),
    },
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

/** A project's machine key, as Spaces store it. */
export function physicalProjectKey(environmentId: string, projectId: string): string {
  return `${environmentId}:${projectId}`;
}

/**
 * Folds the sidebar keys earlier builds stored into the machine keys `projectRefs` recorded for
 * them, then drops `projectRefs`. A key with no record stays as it is.
 */
export function migrateProjectRefs(state: SidebarSpaces): SidebarSpaces {
  if (Object.keys(state.projectRefs).length === 0) return state;
  const machineKeys = (key: string) => {
    const refs = state.projectRefs[key] ?? [];
    return refs.length > 0 ? refs : [key];
  };
  const projectDefaults: Record<string, SidebarSpaceId> = {};
  // A default stored under a machine key already wins over one stored under a sidebar key.
  for (const [key, id] of Object.entries(state.projectDefaults)) {
    if (machineKeys(key).includes(key)) projectDefaults[key] = id;
  }
  for (const [key, id] of Object.entries(state.projectDefaults)) {
    for (const machineKey of machineKeys(key)) projectDefaults[machineKey] ??= id;
  }
  return {
    ...state,
    spaces: state.spaces.map((space) => ({
      ...space,
      projectKeys: [...new Set(space.projectKeys.flatMap(machineKeys))],
    })),
    projectDefaults,
    projectRefs: {},
  };
}

/**
 * A client's Spaces from before the server held them. An empty server takes them all; otherwise
 * only Spaces whose names it lacks are added, with their projects' defaults and threads where
 * the server has none.
 */
function importLocalSpaces(state: SidebarSpaces, localState: SidebarSpaces): SidebarSpaces {
  const local = migrateProjectRefs(localState);
  if (local.spaces.length === 0) return state;
  if (state.spaces.length === 0) return local;
  const names = new Set(state.spaces.map((space) => space.name.trim().toLowerCase()));
  const added = local.spaces.filter(
    (space) => !names.has(space.name.trim().toLowerCase()) && !spaceExists(state, space.id),
  );
  if (added.length === 0) return state;
  const addedIds = new Set<string>(added.map((space) => space.id));
  const pick = <V>(record: Readonly<Record<string, V>>, taken: Readonly<Record<string, unknown>>) =>
    Object.fromEntries(
      Object.entries(record).filter(
        ([key, id]) => addedIds.has(String(id)) && !Object.hasOwn(taken, key),
      ),
    );
  return {
    ...state,
    spaces: [...state.spaces, ...added],
    projectDefaults: {
      ...state.projectDefaults,
      ...pick(local.projectDefaults, state.projectDefaults),
    },
    threadOverrides: {
      ...state.threadOverrides,
      ...pick(local.threadOverrides, state.threadOverrides),
    },
  };
}

const targetSpace = (target: SidebarSpaceId | "inbox" | "inherit") =>
  target === "inbox" ? null : target;

/** Applies one operation. `deleted` is set when a delete removed a Space, for its undo. */
export function applySidebarSpacesOperation(
  state: SidebarSpaces,
  operation: SidebarSpacesOperation,
): { readonly state: SidebarSpaces; readonly deleted?: DeletedSpace } {
  switch (operation._tag) {
    case "create":
      return { state: createSpace(state, operation) };
    case "update":
      return { state: updateSpace(state, operation.spaceId, operation) };
    case "reorder":
      return { state: reorderSpace(state, operation.spaceId, operation.index) };
    case "delete": {
      const result = deleteSpace(state, operation.spaceId);
      return result.deleted === null ? { state } : { state: result.state, deleted: result.deleted };
    }
    case "restore":
      return { state: restoreSpace(state, operation.deleted) };
    case "setProjectMembership":
      return {
        state: setProjectInSpace(state, operation.spaceId, operation.projectKeys, operation.member),
      };
    case "setProjectDefault":
      return {
        state: setProjectDefaultSpace(state, operation.projectKeys, operation.spaceId),
      };
    case "moveThreads": {
      // A move to a Space deleted meanwhile leaves the threads where they are.
      if (
        operation.to !== "inbox" &&
        operation.to !== "inherit" &&
        !spaceExists(state, operation.to)
      )
        return { state };
      const to = targetSpace(operation.to);
      return {
        state: operation.threads.reduce(
          (current, thread) => moveThreadToSpace(current, thread, to),
          state,
        ),
      };
    }
    case "placeNewThread":
      return {
        state: placeNewThread(state, resolveSpaceView(state, operation.view), operation.thread),
      };
    case "importLocal":
      return { state: importLocalSpaces(state, operation.state) };
  }
}

/**
 * A thread an agent launches joins `spaceId` when given, else the Space its caller is in. An
 * override is stored only when that differs from where the thread would land on its own.
 */
export function placeLaunchedThread(
  state: SidebarSpaces,
  input: {
    readonly launched: SpaceThread;
    readonly caller: SpaceThread | null;
    readonly spaceId?: SidebarSpaceId | undefined;
  },
): SidebarSpaces {
  if (input.spaceId !== undefined) {
    return spaceExists(state, input.spaceId)
      ? moveThreadToSpace(state, input.launched, input.spaceId)
      : state;
  }
  if (input.caller === null || state.spaces.length === 0) return state;
  const callerSpace = resolveThreadSpace(state, input.caller);
  if (resolveThreadSpace(state, input.launched) === callerSpace) return state;
  return moveThreadToSpace(state, input.launched, callerSpace);
}

/**
 * What a client does with the Spaces it kept locally before the server held them: nothing, wait
 * for the server's, or send them to it (see `importLocalSpaces`) and then clear them.
 */
export function localSpacesMigration(
  local: SidebarSpaces,
  server: SidebarSpaces | null,
): "done" | "wait" | "import" {
  if (local.spaces.length === 0) return "done";
  return server === null ? "wait" : "import";
}
