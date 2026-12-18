import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentThreadShell } from "./models.ts";
import {
  nestThreadGroupMembers,
  saveThreadNestChoice,
  threadNestCollapsed,
} from "./threadGroups.ts";

const billing = { id: "billing", name: "Billing revamp" };
const docs = { id: "docs", name: "Docs" };

function shell(
  id: string,
  options: {
    readonly group?: typeof billing | null;
    readonly launchedBy?: string | null;
    readonly forkOf?: string;
    readonly subagentOf?: string;
    readonly working?: boolean;
  } = {},
): EnvironmentThreadShell {
  const parent = options.forkOf ?? options.subagentOf;
  const thread: Partial<EnvironmentThreadShell> = {
    id: ThreadId.make(id),
    environmentId: EnvironmentId.make("env-a"),
    archivedAt: null,
    ...(options.group === null ? {} : { group: options.group ?? billing }),
    ...(options.launchedBy === undefined
      ? {}
      : { launchedBy: options.launchedBy === null ? null : ThreadId.make(options.launchedBy) }),
    lineage: {
      parentThreadId: parent === undefined ? null : ThreadId.make(parent),
      relationshipToParent:
        options.forkOf !== undefined
          ? "fork"
          : options.subagentOf !== undefined
            ? "subagent"
            : null,
      rootThreadId: ThreadId.make(id),
    },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: options.working ? ({ status: "running" } as EnvironmentThreadShell["runtime"]) : null,
  };
  return thread as EnvironmentThreadShell;
}

const ids = (threads: readonly EnvironmentThreadShell[]) => threads.map((thread) => thread.id);

describe("nestThreadGroupMembers", () => {
  it("moves launched threads under their starter, a grandchild beside its parent", () => {
    const review = shell("review", { launchedBy: "plan" });
    const fix = shell("fix", { launchedBy: "review" });
    const plan = shell("plan");
    const nested = nestThreadGroupMembers([review, shell("research"), plan, fix]);

    expect(ids(nested.threads)).toEqual(["research", "plan", "review", "fix"]);
    expect(ids(nested.childrenOf.get(plan) ?? [])).toEqual(["review", "fix"]);
    expect(nested.starterOf.get(fix)).toBe(plan);
  });

  it("nests a fork under its source until the user un-nests it", () => {
    const plan = shell("plan");
    const nested = nestThreadGroupMembers([
      plan,
      shell("plan-fork", { forkOf: "plan" }),
      shell("plan-fork-flat", { forkOf: "plan", launchedBy: null }),
    ]);

    expect(ids(nested.childrenOf.get(plan) ?? [])).toEqual(["plan-fork"]);
  });

  it("leaves a thread flat when its starter is in another group or another section", () => {
    const threads = [
      shell("notes", { group: docs }),
      shell("draft", { group: docs }),
      shell("review", { launchedBy: "notes" }),
      // Its starter, "plan", is settled: it is not in this section's list.
      shell("fix", { launchedBy: "plan" }),
    ];
    const nested = nestThreadGroupMembers(threads);

    expect(nested.threads).toBe(threads);
    expect(nested.childrenOf.size).toBe(0);
  });

  it("reaches a starter in the list through an ancestor the list leaves out", () => {
    const plan = shell("plan");
    const subagent = shell("plan-helper", { subagentOf: "plan", group: null });
    const nested = nestThreadGroupMembers(
      [plan, shell("research"), shell("tests", { launchedBy: "plan-helper" })],
      (_environmentId, threadId) => (threadId === subagent.id ? subagent : undefined),
    );

    expect(ids(nested.threads)).toEqual(["plan", "tests", "research"]);
  });
});

describe("threadNestCollapsed", () => {
  const children = [shell("review"), shell("fix")];

  it("stays open while a nested thread works, and closes once they are idle", () => {
    expect(
      threadNestCollapsed("plan", [...children, shell("tests", { working: true })], new Set()),
    ).toBe(false);
    expect(threadNestCollapsed("plan", children, new Set())).toBe(true);
  });

  it("keeps the user's latest choice over the default", () => {
    const opened = saveThreadNestChoice(["closed:plan", "open:other"], "plan", false);

    expect(opened).toEqual(["open:other", "open:plan"]);
    expect(threadNestCollapsed("plan", children, new Set(opened))).toBe(false);
    expect(
      saveThreadNestChoice(
        Array.from({ length: 200 }, (_, index) => `open:${index}`),
        "plan",
        true,
      ),
    ).toHaveLength(200);
  });
});
