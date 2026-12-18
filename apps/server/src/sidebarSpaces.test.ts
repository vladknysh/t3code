import { assert, describe, it } from "@effect/vitest";
import { EMPTY_SIDEBAR_SPACES } from "@t3tools/contracts";
import { setProjectInSpace } from "@t3tools/shared/sidebarSpaces";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerSettings from "./serverSettings.ts";
import * as SidebarSpaces from "./sidebarSpaces.ts";

const layer = SidebarSpaces.layer.pipe(Layer.provideMerge(ServerSettings.layerTest()));

const HOME = "space-home" as const;
const WORK = "space-work" as const;
const ENV = "env-1";

const createBoth = Effect.gen(function* () {
  const spaces = yield* SidebarSpaces.SidebarSpacesService;
  yield* spaces.apply({ _tag: "create", id: HOME, name: "Home" });
  yield* spaces.apply({ _tag: "create", id: WORK, name: "Work" });
  return spaces;
});

// Each test starts from empty settings.
describe("SidebarSpacesService", () => {
  it.effect("keeps every write when windows and agents change Spaces at once", () =>
    Effect.gen(function* () {
      const spaces = yield* createBoth;
      const keys = Array.from({ length: 20 }, (_, index) => `${ENV}:thread-${index}`);
      yield* Effect.forEach(
        keys,
        (key, index) =>
          spaces.apply({
            _tag: "moveThreads",
            threads: [{ key, projectKey: null }],
            to: index % 2 === 0 ? HOME : "inbox",
          }),
        { concurrency: "unbounded" },
      );
      const state = yield* spaces.read;
      assert.strictEqual(Object.keys(state.threadOverrides).length, keys.length);
      assert.strictEqual(state.threadOverrides[`${ENV}:thread-0`], HOME);
      assert.strictEqual(state.threadOverrides[`${ENV}:thread-1`], null);

      // "inherit" removes the override, so the thread follows its project again.
      yield* spaces.apply({
        _tag: "moveThreads",
        threads: [{ key: `${ENV}:thread-0`, projectKey: null }],
        to: "inherit",
      });
      assert.isFalse(Object.hasOwn((yield* spaces.read).threadOverrides, `${ENV}:thread-0`));
    }).pipe(Effect.provide(layer)),
  );

  it.effect("returns what a delete removed, and restore puts it back in place", () =>
    Effect.gen(function* () {
      const spaces = yield* createBoth;
      yield* spaces.apply({
        _tag: "moveThreads",
        threads: [{ key: `${ENV}:t1`, projectKey: null }],
        to: HOME,
      });
      const { deleted } = yield* spaces.apply({ _tag: "delete", spaceId: HOME });
      assert.isDefined(deleted);
      const afterDelete = yield* spaces.read;
      assert.deepStrictEqual(
        afterDelete.spaces.map((space) => space.id),
        [WORK],
      );
      assert.isFalse(Object.hasOwn(afterDelete.threadOverrides, `${ENV}:t1`));

      yield* spaces.apply({ _tag: "restore", deleted: deleted! });
      const restored = yield* spaces.read;
      assert.deepStrictEqual(
        restored.spaces.map((space) => space.id),
        [HOME, WORK],
      );
      assert.strictEqual(restored.threadOverrides[`${ENV}:t1`], HOME);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("puts an agent's launched thread in its caller's Space, or the one it names", () =>
    Effect.gen(function* () {
      const spaces = yield* createBoth;
      // The caller's project defaults to Home; its child thread follows it there.
      yield* spaces.modify((state) => ({
        state: setProjectInSpace(state, HOME, `${ENV}:project-a`, true),
      }));
      const caller = {
        id: "caller",
        projectId: "project-b",
        lineage: { parentThreadId: "parent" },
      };
      yield* spaces.apply({
        _tag: "moveThreads",
        threads: [{ key: `${ENV}:parent`, projectKey: null }],
        to: WORK,
      });

      yield* SidebarSpaces.placeAgentLaunchedThread({
        environmentId: ENV,
        launched: { id: "launched", projectId: "project-a" },
        callerEnvironmentId: ENV,
        caller,
      });
      assert.strictEqual((yield* spaces.read).threadOverrides[`${ENV}:launched`], WORK);

      // A thread that already lands in the caller's Space gets no override.
      yield* spaces.apply({
        _tag: "moveThreads",
        threads: [{ key: `${ENV}:caller`, projectKey: null }],
        to: HOME,
      });
      yield* SidebarSpaces.placeAgentLaunchedThread({
        environmentId: ENV,
        launched: { id: "sibling", projectId: "project-a" },
        callerEnvironmentId: ENV,
        caller,
      });
      assert.isFalse(Object.hasOwn((yield* spaces.read).threadOverrides, `${ENV}:sibling`));

      yield* SidebarSpaces.placeAgentLaunchedThread({
        environmentId: "env-2",
        launched: { id: "remote", projectId: "project-a" },
        callerEnvironmentId: ENV,
        caller,
        spaceId: WORK,
      });
      assert.strictEqual((yield* spaces.read).threadOverrides["env-2:remote"], WORK);
    }).pipe(Effect.provide(layer)),
  );

  it.effect("imports a client's local Spaces only while the server has none", () =>
    Effect.gen(function* () {
      const spaces = yield* SidebarSpaces.SidebarSpacesService;
      const local = (name: string) => ({
        ...EMPTY_SIDEBAR_SPACES,
        spaces: [{ id: HOME, name, color: "blue", projectKeys: [] }],
      });
      yield* spaces.apply({ _tag: "importLocal", state: local("First") });
      yield* spaces.apply({ _tag: "importLocal", state: local("Second") });
      assert.deepStrictEqual(
        (yield* spaces.read).spaces.map((space) => space.name),
        ["First"],
      );
    }).pipe(Effect.provide(layer)),
  );
});
