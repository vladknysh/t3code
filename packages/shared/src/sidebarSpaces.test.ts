import { EMPTY_SIDEBAR_SPACES, type SidebarSpaces } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applySidebarSpacesOperation,
  createSpace,
  cycleSpaceView,
  deleteSpace,
  localSpacesMigration,
  moveThreadToSpace,
  placeNewThread,
  reconcileProjectKeys,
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

const thread = (key: string, projectKey: string | null = "repo-a") => ({ key, projectKey });

describe("resolveThreadSpace", () => {
  it("prefers the override, then the parent, then the project default, then the Inbox", () => {
    let state = setProjectInSpace(twoSpaces(), HOME, "repo-a", true);
    expect(resolveThreadSpace(state, thread("t1"))).toBe(HOME);
    expect(resolveThreadSpace(state, thread("t2", "repo-b"))).toBeNull();
    expect(resolveThreadSpace(state, thread("t3", null))).toBeNull();

    state = moveThreadToSpace(state, thread("parent", "repo-b"), WORK);
    expect(
      resolveThreadSpace(state, { ...thread("child"), parent: thread("parent", "repo-b") }),
    ).toBe(WORK);

    state = moveThreadToSpace(state, thread("t1"), null);
    expect(resolveThreadSpace(state, thread("t1"))).toBeNull();
  });

  it("makes the first Space a project joins its default, and keeps one default across memberships", () => {
    let state = setProjectInSpace(twoSpaces(), WORK, "repo-a", true);
    state = setProjectInSpace(state, HOME, "repo-a", true);
    expect(state.projectDefaults["repo-a"]).toBe(WORK);
    expect(resolveThreadSpace(state, thread("t1"))).toBe(WORK);

    state = setProjectDefaultSpace(state, "repo-a", HOME);
    expect(resolveThreadSpace(state, thread("t1"))).toBe(HOME);

    state = setProjectInSpace(state, HOME, "repo-a", false);
    expect(state.projectDefaults["repo-a"]).toBe(WORK);
    state = setProjectInSpace(state, WORK, "repo-a", false);
    expect(state.projectDefaults).toEqual({});
  });
});

describe("placeNewThread", () => {
  const withHomeDefault = () => setProjectInSpace(twoSpaces(), HOME, "repo-a", true);

  it("pins to the view even when it is the project's default, so a later default change keeps it", () => {
    let state = placeNewThread(withHomeDefault(), HOME, thread("t1"));
    expect(state.threadOverrides).toEqual({ t1: HOME });
    state = setProjectDefaultSpace(state, "repo-a", WORK);
    expect(resolveThreadSpace(state, thread("t1"))).toBe(HOME);
    expect(resolveThreadSpace(state, thread("t2"))).toBe(WORK);
  });

  it("stores an override when the view is another Space", () => {
    const next = placeNewThread(withHomeDefault(), WORK, thread("t1"));
    expect(next.threadOverrides).toEqual({ t1: WORK });
  });

  it("pins to the Inbox, so the thread stays there when its project later joins a Space", () => {
    let state = placeNewThread(twoSpaces(), "inbox", thread("t1", "repo-b"));
    expect(state.threadOverrides).toEqual({ t1: null });
    state = setProjectInSpace(state, WORK, "repo-b", true);
    expect(resolveThreadSpace(state, thread("t1", "repo-b"))).toBeNull();
  });

  it("leaves placement to the project when Spaces are ignored", () => {
    const state = withHomeDefault();
    expect(placeNewThread(state, "all", thread("t1"))).toBe(state);
  });
});

describe("deleteSpace", () => {
  it("drops its overrides and memberships so threads fall back, and undo restores them", () => {
    let state = setProjectInSpace(twoSpaces(), WORK, "repo-a", true);
    state = setProjectInSpace(state, HOME, "repo-a", true);
    state = moveThreadToSpace(state, thread("t1", "repo-b"), WORK);

    const { state: afterDelete, deleted } = deleteSpace(state, WORK);
    expect(afterDelete.spaces.map((space) => space.id)).toEqual([HOME]);
    expect(resolveThreadSpace(afterDelete, thread("t1", "repo-b"))).toBeNull();
    expect(resolveThreadSpace(afterDelete, thread("t2"))).toBe(HOME);

    const restored = restoreSpace(afterDelete, deleted!);
    expect(restored.spaces.map((space) => space.id)).toEqual([HOME, WORK]);
    expect(resolveThreadSpace(restored, thread("t1", "repo-b"))).toBe(WORK);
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

  it("ignores a default that points to a deleted Space", () => {
    const state = twoSpaces();
    expect(setProjectDefaultSpace(state, "repo-a", "space-gone")).toBe(state);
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

describe("reconcileProjectKeys", () => {
  const folder = { projectKey: "mbp:/work/side-app", physicalKeys: ["mbp:p1"] };
  const repo = { projectKey: "github.com/acme/side-app", physicalKeys: ["mbp:p1", "mini:p9"] };

  it("follows a project to its new key when it gains a git remote", () => {
    let state = setProjectInSpace(twoSpaces(), WORK, folder.projectKey, true);
    state = reconcileProjectKeys(state, [folder]);
    expect(state.projectRefs).toEqual({ [folder.projectKey]: ["mbp:p1"] });

    state = reconcileProjectKeys(state, [repo]);
    expect(state.spaces.find((space) => space.id === WORK)?.projectKeys).toEqual([repo.projectKey]);
    expect(state.projectDefaults).toEqual({ [repo.projectKey]: WORK });
    expect(state.projectRefs).toEqual({ [repo.projectKey]: ["mbp:p1", "mini:p9"] });
    expect(resolveThreadSpace(state, thread("t1", repo.projectKey))).toBe(WORK);
  });

  it("leaves keys of projects that are not loaded alone, and changes nothing twice", () => {
    let state = setProjectInSpace(twoSpaces(), WORK, folder.projectKey, true);
    state = reconcileProjectKeys(state, [folder]);
    const offline = reconcileProjectKeys(state, [
      { projectKey: "other", physicalKeys: ["mbp:p2"] },
    ]);
    expect(offline.spaces.find((space) => space.id === WORK)?.projectKeys).toEqual([
      folder.projectKey,
    ]);
    expect(offline.projectDefaults).toEqual(state.projectDefaults);
    expect(reconcileProjectKeys(state, [folder])).toBe(state);
  });
});

describe("localSpacesMigration", () => {
  it("imports local Spaces into an empty server, keeps a server's own, and waits for it to load", () => {
    const local = twoSpaces();
    expect(localSpacesMigration(EMPTY_SIDEBAR_SPACES, null)).toBe("done");
    expect(localSpacesMigration(local, null)).toBe("wait");
    expect(localSpacesMigration(local, EMPTY_SIDEBAR_SPACES)).toBe("import");
    expect(
      localSpacesMigration(local, createSpace(EMPTY_SIDEBAR_SPACES, { id: WORK, name: "W" })),
    ).toBe("clear");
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
