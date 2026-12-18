import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ThreadRunSummary, ThreadRuntimeSummary } from "./models.ts";
import { summarizeThreadAttention, threadAttentionBucket } from "./threadAttention.ts";

const runtime = (status: ThreadRuntimeSummary["status"]): ThreadRuntimeSummary => ({
  status,
  activeRunId: status === "running" ? RunId.make("run-1") : null,
  providerInstanceId: ProviderInstanceId.make("codex"),
  providerName: "Codex",
  lastError: null,
  updatedAt: "2026-12-18T10:00:00.000Z",
});

const completedRun: ThreadRunSummary = {
  runId: RunId.make("run-1"),
  status: "completed",
  requestedAt: "2026-12-18T10:00:00.000Z",
  startedAt: "2026-12-18T10:00:01.000Z",
  completedAt: "2026-12-18T10:05:00.000Z",
  assistantMessageId: null,
};

const idle = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  latestRun: completedRun,
  runtime: runtime("completed"),
  lastVisitedAt: "2026-12-18T10:06:00.000Z",
};

describe("threadAttentionBucket", () => {
  it("counts a running agent as working", () => {
    expect(threadAttentionBucket({ ...idle, runtime: runtime("running") })).toBe("working");
  });

  it("puts approvals, questions and failures under needs you", () => {
    expect(threadAttentionBucket({ ...idle, hasPendingApprovals: true })).toBe("needsYou");
    expect(threadAttentionBucket({ ...idle, hasPendingUserInput: true })).toBe("needsYou");
    expect(threadAttentionBucket({ ...idle, runtime: runtime("failed") })).toBe("needsYou");
  });

  it("counts a result finished after the last visit as done, and drops it once opened", () => {
    expect(threadAttentionBucket({ ...idle, lastVisitedAt: "2026-12-18T10:04:00.000Z" })).toBe(
      "done",
    );
    expect(threadAttentionBucket(idle)).toBeNull();
  });

  it("leaves out a thread blocked on another thread", () => {
    expect(
      threadAttentionBucket({ ...idle, runtime: runtime("running"), blockedOnThreadWait: true }),
    ).toBeNull();
  });

  it("leaves out work on a machine that is offline", () => {
    expect(
      threadAttentionBucket({
        ...idle,
        runtime: runtime("running"),
        connectionPhase: "offline",
      }),
    ).toBeNull();
  });
});

describe("summarizeThreadAttention", () => {
  it("keeps input order inside each bucket", () => {
    const a = { ...idle, id: "a", runtime: runtime("running") };
    const b = { ...idle, id: "b", hasPendingApprovals: true };
    const c = { ...idle, id: "c", runtime: runtime("running") };
    const summary = summarizeThreadAttention([a, b, c, { ...idle, id: "d" }]);
    expect(summary.working.map((thread) => thread.id)).toEqual(["a", "c"]);
    expect(summary.needsYou.map((thread) => thread.id)).toEqual(["b"]);
    expect(summary.done).toEqual([]);
  });
});
