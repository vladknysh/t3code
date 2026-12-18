import type {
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
 * default Space, else the Inbox (`null`).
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
  input: {
    readonly id: SidebarSpaceId;
    readonly name: string;
    readonly color?: string | undefined;
  },
): SidebarSpaces {
  if (spaceExists(state, input.id)) return state;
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
  patch: { readonly name?: string | undefined; readonly color?: string | undefined },
): SidebarSpaces {
  const space = state.spaces.find((candidate) => candidate.id === id);
  if (space === undefined) return state;
  const name = patch.name ?? space.name;
  const color = patch.color ?? space.color;
  if (name === space.name && color === space.color) return state;
  return {
    ...state,
    spaces: state.spaces.map((candidate) =>
      candidate.id === id ? { ...candidate, name, color } : candidate,
    ),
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
    spaces: spliced(state.spaces, next === -1 ? state.spaces.length : next, 0, deleted.space),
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

/** A project's per-machine key, as `projectRefs` stores it. */
export function physicalProjectKey(environmentId: string, projectId: string): string {
  return `${environmentId}:${projectId}`;
}

/**
 * The stored key for a project known only by its machine key, as on the server, which cannot
 * see how a client groups projects. A project no client has grouped yet is stored under its
 * machine key; `reconcileProjectKeys` moves it to the client's key on the next sidebar render.
 */
export function storedProjectKey(state: SidebarSpaces, physicalKey: string): string {
  if (Object.hasOwn(state.projectRefs, physicalKey)) return physicalKey;
  for (const [key, refs] of Object.entries(state.projectRefs)) {
    if (refs.includes(physicalKey)) return key;
  }
  return physicalKey;
}

/** Records that `key` stands for the machine key, so a client can re-key it. */
export function rememberProjectRef(
  state: SidebarSpaces,
  key: string,
  physicalKey: string,
): SidebarSpaces {
  const refs = state.projectRefs[key] ?? [];
  if (refs.includes(physicalKey)) return state;
  return { ...state, projectRefs: { ...state.projectRefs, [key]: [...refs, physicalKey] } };
}

/** A client's Spaces from before the server held them. Taken only while the server has none. */
function importLocalSpaces(state: SidebarSpaces, local: SidebarSpaces): SidebarSpaces {
  if (state.spaces.length > 0 || local.spaces.length === 0) return state;
  return local;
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
        state: setProjectInSpace(state, operation.spaceId, operation.projectKey, operation.member),
      };
    case "setProjectDefault":
      return {
        state: setProjectDefaultSpace(state, operation.projectKey, operation.spaceId),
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
    case "reconcileProjectKeys":
      return { state: reconcileProjectKeys(state, operation.groups) };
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
 * What a client does with the Spaces it kept locally before the server held them: wait for the
 * server's, import them into an empty server, or only clear them, since a server that already
 * has Spaces keeps those for every client.
 */
export function localSpacesMigration(
  local: SidebarSpaces,
  server: SidebarSpaces | null,
): "done" | "wait" | "import" | "clear" {
  if (local.spaces.length === 0) return "done";
  if (server === null) return "wait";
  return server.spaces.length === 0 ? "import" : "clear";
}
