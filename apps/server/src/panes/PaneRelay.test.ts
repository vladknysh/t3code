import { describe, expect, it } from "@effect/vitest";
import { ThreadId, type PaneLayoutSnapshot } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";

import * as PaneRelay from "./PaneRelay.ts";

const layout = (threadId: string): PaneLayoutSnapshot => ({
  panes: [
    {
      threadIds: [ThreadId.make(threadId)],
      activeThreadId: ThreadId.make(threadId),
      focused: true,
    },
  ],
  zoomed: false,
});

describe("PaneRelay", () => {
  it.effect("hands intents to the window that reported last, and only while it is connected", () =>
    Effect.gen(function* () {
      const relay = yield* PaneRelay.PaneRelay;
      expect(yield* relay.send({ _tag: "jumpToAttention" })).toBe(false);

      const take = (clientId: string) =>
        relay.subscribe(clientId).pipe(Stream.take(1), Stream.runCollect, Effect.forkScoped);
      const first = yield* take("a");
      const second = yield* take("b");
      yield* Effect.yieldNow;
      yield* relay.report("b", layout("t-b"));
      yield* relay.report("a", layout("t-a"));

      expect(yield* relay.read).toEqual(layout("t-a"));
      // Each open window's Space for t3_space_list, the one used last first.
      expect(yield* relay.readAll).toEqual([layout("t-a"), layout("t-b")]);
      expect(yield* relay.send({ _tag: "zoom", on: true })).toBe(true);
      const delivered = yield* Fiber.join(first);
      expect([...delivered].map(({ intent }) => intent)).toEqual([{ _tag: "zoom", on: true }]);

      // Window a closed its stream, so b is the active window again.
      expect(yield* relay.read).toEqual(layout("t-b"));
      expect(yield* relay.send({ _tag: "jumpToAttention" })).toBe(true);
      expect([...(yield* Fiber.join(second))].map(({ intent }) => intent._tag)).toEqual([
        "jumpToAttention",
      ]);
      expect(yield* relay.read).toBeNull();
    }).pipe(Effect.scoped, Effect.provide(PaneRelay.layer)),
  );
});
