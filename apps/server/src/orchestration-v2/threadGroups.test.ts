import { ThreadId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { newGroupFor, starterProblem } from "./threadGroups.ts";

it("keeps a Myanmar vowel sign with its letter when the name is cut", () => {
  const group = newGroupFor({
    title: `${"a".repeat(79)}ပါ`,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: ThreadId.make("thread-1"),
    },
  });
  assert.equal(group?.name, "a".repeat(79));
});

it.effect("refuses a starter whose own starters lead back, through a fork's source too", () =>
  Effect.gen(function* () {
    const thread = (id: string, launchedBy?: string | null, forkOf?: string) => ({
      id: ThreadId.make(id),
      deletedAt: null,
      ...(launchedBy === undefined
        ? {}
        : { launchedBy: launchedBy === null ? null : ThreadId.make(launchedBy) }),
      lineage: {
        parentThreadId: forkOf === undefined ? null : ThreadId.make(forkOf),
        relationshipToParent: forkOf === undefined ? null : ("fork" as const),
        rootThreadId: ThreadId.make(id),
      },
    });
    const threads = new Map(
      [
        thread("plan"),
        thread("review", "plan"),
        // Nested under its source, "plan", until un-nested.
        thread("plan-fork", undefined, "plan"),
        thread("plan-fork-flat", null, "plan"),
        thread("loop-a", "loop-b"),
        thread("loop-b", "loop-a"),
      ].map((candidate) => [candidate.id, candidate]),
    );
    const problem = (id: string, starter: string, groupId: string | null = null) =>
      starterProblem(
        ThreadId.make(id),
        ThreadId.make(starter),
        (next) => Effect.succeed(threads.get(next) ?? null),
        groupId,
      );
    assert.isNull(yield* problem("plan-fork", "review"));
    assert.isNull(yield* problem("plan", "plan-fork-flat"));
    assert.match((yield* problem("plan", "review")) ?? "", /nested under plan/);
    assert.match((yield* problem("plan", "plan-fork")) ?? "", /nested under plan/);
    assert.match((yield* problem("plan", "loop-a")) ?? "", /loop/);
    assert.match((yield* problem("review", "plan", "other-group")) ?? "", /another thread group/);
  }),
);
