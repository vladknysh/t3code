import { EMPTY_SIDEBAR_SPACES, type SidebarSpaces } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applySidebarSpacesOperation,
  createSpace,
  cycleSpaceView,
  deleteSpace,
  localSpacesMigration,
  moveThreadToSpace,
  migrateProjectRefs,
  placeNewThread,
  projectDefaultSpace,
  projectInSpace,
  resolveThreadSpace,
  restoreSpace,
  setProjectDefaultSpace,
  setProjectInSpace,
} from "./sidebarSpaces.ts";

const HOME = "space-home" as const;
const WORK = "space-work" as const;

function twoSpaces(): SidebarSpaces {
  let state = createSpace(EMPTY_SIDEBAR_SPACES, { id: HOME, name: "Home" });
  state = createSpace(state, { id: WORK, name: "Work" });
  return state;
}

const thread = (key: string, projectKeys: readonly string[] = ["repo-a"]) => ({ key, projectKeys });

describe("resolveThreadSpace", () => {
  it("prefers the override, then the parent, then the project default, then the Inbox", () => {
    let state = setProjectInSpace(twoSpaces(), HOME, ["repo-a"], true);
    expect(resolveThreadSpace(state, thread("t1"))).toBe(HOME);
    expect(resolveThreadSpace(state, thread("t2", ["repo-b"]))).toBeNull();
    expect(resolveThreadSpace(state, thread("t3", []))).toBeNull();

    state = moveThreadToSpace(state, thread("parent", ["repo-b"]), WORK);
    expect(
      resolveThreadSpace(state, { ...thread("child"), parent: thread("parent", ["repo-b"]) }),
    ).toBe(WORK);

    state = moveThreadToSpace(state, thread("t1"), null);
    expect(resolveThreadSpace(state, thread("t1"))).toBeNull();
  });

  it("makes the first Space a project joins its default, and keeps one default across memberships", () => {
    let state = setProjectInSpace(twoSpaces(), WORK, ["repo-a"], true);
    state = setProjectInSpace(state, HOME, ["repo-a"], true);
    expect(state.projectDefaults["repo-a"]).toBe(WORK);
    expect(resolveThreadSpace(state, thread("t1"))).toBe(WORK);

    state = setProjectDefaultSpace(state, ["repo-a"], HOME);
    expect(resolveThreadSpace(state, thread("t1"))).toBe(HOME);

    state = setProjectInSpace(state, HOME, ["repo-a"], false);
    expect(state.projectDefaults["repo-a"]).toBe(WORK);
    state = setProjectInSpace(state, WORK, ["repo-a"], false);
    expect(state.projectDefaults).toEqual({});
  });
});

describe("placeNewThread", () => {
  const withHomeDefault = () => setProjectInSpace(twoSpaces(), HOME, ["repo-a"], true);

  it("pins to the view even when it is the project's default, so a later default change keeps it", () => {
    let state = placeNewThread(withHomeDefault(), HOME, thread("t1"));
    expect(state.threadOverrides).toEqual({ t1: HOME });
    state = setProjectDefaultSpace(state, ["repo-a"], WORK);
    expect(resolveThreadSpace(state, thread("t1"))).toBe(HOME);
    expect(resolveThreadSpace(state, thread("t2"))).toBe(WORK);
  });

  it("stores an override when the view is another Space", () => {
    const next = placeNewThread(withHomeDefault(), WORK, thread("t1"));
    expect(next.threadOverrides).toEqual({ t1: WORK });
  });

  it("pins to the Inbox, so the thread stays there when its project later joins a Space", () => {
    let state = placeNewThread(twoSpaces(), "inbox", thread("t1", ["repo-b"]));
    expect(state.threadOverrides).toEqual({ t1: null });
    state = setProjectInSpace(state, WORK, ["repo-b"], true);
    expect(resolveThreadSpace(state, thread("t1", ["repo-b"]))).toBeNull();
  });

  it("leaves placement to the project when Spaces are ignored", () => {
    const state = withHomeDefault();
    expect(placeNewThread(state, "all", thread("t1"))).toBe(state);
  });
});

describe("deleteSpace", () => {
  it("drops its overrides and memberships so threads fall back, and undo restores them", () => {
    let state = setProjectInSpace(twoSpaces(), WORK, ["repo-a"], true);
    state = setProjectInSpace(state, HOME, ["repo-a"], true);
    state = moveThreadToSpace(state, thread("t1", ["repo-b"]), WORK);

    const { state: afterDelete, deleted } = deleteSpace(state, WORK);
    expect(afterDelete.spaces.map((space) => space.id)).toEqual([HOME]);
    expect(resolveThreadSpace(afterDelete, thread("t1", ["repo-b"]))).toBeNull();
    expect(resolveThreadSpace(afterDelete, thread("t2"))).toBe(HOME);

    const restored = restoreSpace(afterDelete, deleted!);
    expect(restored.spaces.map((space) => space.id)).toEqual([HOME, WORK]);
    expect(resolveThreadSpace(restored, thread("t1", ["repo-b"]))).toBe(WORK);
    expect(resolveThreadSpace(restored, thread("t2"))).toBe(WORK);
  });
});

describe("restoreSpace", () => {
  it("keeps the original order when several deletes are undone in order", () => {
    let state = createSpace(twoSpaces(), { id: "space-c", name: "C" });
    const first = deleteSpace(state, HOME);
    const second = deleteSpace(first.state, WORK);
    state = restoreSpace(second.state, first.deleted!);
    state = restoreSpace(state, second.deleted!);
    expect(state.spaces.map((space) => space.id)).toEqual([HOME, WORK, "space-c"]);
  });

  it("keeps the order when several deletes are undone newest first", () => {
    let state = createSpace(twoSpaces(), { id: "space-c", name: "C" });
    const first = deleteSpace(state, HOME);
    const second = deleteSpace(first.state, WORK);
    state = restoreSpace(second.state, second.deleted!);
    state = restoreSpace(state, first.deleted!);
    expect(state.spaces.map((space) => space.id)).toEqual([HOME, WORK, "space-c"]);
  });

  it("keeps a default picked after the delete", () => {
    let state = createSpace(twoSpaces(), { id: "space-c", name: "C" });
    state = setProjectDefaultSpace(state, ["repo-a"], WORK);
    state = setProjectInSpace(state, HOME, ["repo-a"], true);
    state = setProjectInSpace(state, "space-c", ["repo-a"], true);
    const { state: afterDelete, deleted } = deleteSpace(state, WORK);
    expect(afterDelete.projectDefaults["repo-a"]).toBe(HOME);

    expect(restoreSpace(afterDelete, deleted!).projectDefaults["repo-a"]).toBe(WORK);
    const picked = setProjectDefaultSpace(afterDelete, ["repo-a"], "space-c");
    expect(restoreSpace(picked, deleted!).projectDefaults["repo-a"]).toBe("space-c");
  });

  it("ignores a default that points to a deleted Space", () => {
    const state = twoSpaces();
    expect(setProjectDefaultSpace(state, ["repo-a"], "space-gone")).toBe(state);
  });
});

describe("cycleSpaceView", () => {
  it("walks Inbox then each Space and wraps both ways", () => {
    const state = twoSpaces();
    expect(cycleSpaceView(state, "inbox", 1)).toBe(HOME);
    expect(cycleSpaceView(state, WORK, 1)).toBe("inbox");
    expect(cycleSpaceView(state, "inbox", -1)).toBe(WORK);
    expect(cycleSpaceView(state, "all", 1)).toBe("inbox");
  });
});

describe("machine project keys", () => {
  // The same repo on two machines. Device A groups both copies; device B lists each on its own.
  const onA = ["mbp:p1", "mini:p9"];
  const onB = ["mbp:p1"];

  it("lets devices that group projects differently agree without rewriting the stored keys", () => {
    const state = setProjectInSpace(twoSpaces(), WORK, onA, true);
    const work = state.spaces.find((space) => space.id === WORK)!;
    expect(work.projectKeys).toEqual(onA);
    expect(projectInSpace(work, onB)).toBe(true);
    expect(projectInSpace(work, ["mini:p9"])).toBe(true);
    expect(resolveThreadSpace(state, thread("t1", onB))).toBe(WORK);
    expect(resolveThreadSpace(state, thread("t2", onA))).toBe(WORK);
  });

  it("takes the first Space in order when a project's machine keys disagree on the default", () => {
    let state = setProjectDefaultSpace(twoSpaces(), ["mbp:p1"], WORK);
    state = setProjectDefaultSpace(state, ["mini:p9"], HOME);
    expect(projectDefaultSpace(state, onA)).toBe(HOME);
    expect(projectDefaultSpace(state, onB)).toBe(WORK);
  });

  it("removes every machine key of a project together", () => {
    let state = setProjectInSpace(twoSpaces(), WORK, onA, true);
    state = setProjectInSpace(state, WORK, onA, false);
    expect(state.spaces.find((space) => space.id === WORK)?.projectKeys).toEqual([]);
    expect(state.projectDefaults).toEqual({});
  });

  it("folds sidebar keys from earlier builds into the machine keys behind them, once", () => {
    const legacy: SidebarSpaces = {
      ...setProjectInSpace(twoSpaces(), WORK, ["github.com/acme/app", "mbp:p2"], true),
      projectDefaults: { "github.com/acme/app": WORK, "mini:p9": HOME, "mbp:p2": WORK },
      projectRefs: { "github.com/acme/app": onA, "mbp:p2": ["mbp:p2"] },
    };
    const migrated = migrateProjectRefs(legacy);
    expect(migrated.spaces.find((space) => space.id === WORK)?.projectKeys).toEqual([
      "mbp:p1",
      "mini:p9",
      "mbp:p2",
    ]);
    // A default already stored under a machine key wins.
    expect(migrated.projectDefaults).toEqual({ "mbp:p1": WORK, "mini:p9": HOME, "mbp:p2": WORK });
    expect(migrated.projectRefs).toEqual({});
    expect(migrateProjectRefs(migrated)).toBe(migrated);
  });
});

describe("local Spaces migration", () => {
  it("waits for the server's Spaces, then sends any local ones", () => {
    const local = twoSpaces();
    expect(localSpacesMigration(EMPTY_SIDEBAR_SPACES, null)).toBe("done");
    expect(localSpacesMigration(local, null)).toBe("wait");
    expect(localSpacesMigration(local, EMPTY_SIDEBAR_SPACES)).toBe("import");
    expect(localSpacesMigration(local, twoSpaces())).toBe("import");
  });

  it("adds only the Spaces whose names the server lacks, with their defaults and threads", () => {
    const server = setProjectDefaultSpace(
      createSpace(EMPTY_SIDEBAR_SPACES, { id: "space-server-home", name: "home" }),
      ["mbp:p1"],
      "space-server-home",
    );
    let local = createSpace(twoSpaces(), { id: "space-errands", name: "Errands" });
    local = setProjectDefaultSpace(local, ["mbp:p1"], "space-errands");
    local = setProjectDefaultSpace(local, ["mbp:p2"], "space-errands");
    local = moveThreadToSpace(local, thread("t1"), "space-errands");
    const merged = applySidebarSpacesOperation(server, { _tag: "importLocal", state: local }).state;
    expect(merged.spaces.map((space) => space.name)).toEqual(["home", "Work", "Errands"]);
    expect(merged.projectDefaults).toEqual({
      "mbp:p1": "space-server-home",
      "mbp:p2": "space-errands",
    });
    expect(merged.threadOverrides).toEqual({ t1: "space-errands" });
    expect(applySidebarSpacesOperation(merged, { _tag: "importLocal", state: local }).state).toBe(
      merged,
    );
  });
});

describe("applySidebarSpacesOperation", () => {
  it("returns its input when the state already shows the change, so a client can drop it", () => {
    const state = twoSpaces();
    for (const operation of [
      { _tag: "create", id: HOME, name: "Home" },
      { _tag: "update", spaceId: HOME, name: "Home" },
      { _tag: "reorder", spaceId: WORK, index: 1 },
      { _tag: "delete", spaceId: "space-gone" },
      { _tag: "moveThreads", threads: [thread("t1")], to: "inherit" },
      { _tag: "importLocal", state: twoSpaces() },
    ] as const) {
      expect(applySidebarSpacesOperation(state, operation).state).toBe(state);
    }
    expect(
      applySidebarSpacesOperation(state, {
        _tag: "reorder",
        spaceId: WORK,
        index: 0,
      }).state.spaces.map((space) => space.id),
    ).toEqual([WORK, HOME]);
  });
});

describe("Space icons", () => {
  it("sets an icon, keeps it on other edits, and removes it with null", () => {
    const rocket = { kind: "lucide", name: "rocket", color: "violet" } as const;
    const update = (state: SidebarSpaces, patch: object) =>
      applySidebarSpacesOperation(state, { _tag: "update", spaceId: WORK, ...patch }).state;
    const work = (state: SidebarSpaces) => state.spaces.find((space) => space.id === WORK);

    let state = update(twoSpaces(), { icon: rocket });
    expect(work(state)?.icon).toEqual(rocket);
    state = update(state, { name: "Day job" });
    expect(work(state)?.icon).toEqual(rocket);
    state = update(state, { icon: null });
    expect(work(state)).not.toHaveProperty("icon");
  });
});
