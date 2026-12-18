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

const NOW = "2026-12-18T11:00:00.000Z";

const idle = {
  hasPendingApprovals: false,
  hasPendingUserInput: false,
  latestRun: completedRun,
  runtime: runtime("completed"),
  lastVisitedAt: "2026-12-18T10:06:00.000Z",
};

describe("threadAttentionBucket", () => {
  it("counts a running agent as working", () => {
    expect(threadAttentionBucket({ ...idle, runtime: runtime("running") }, NOW)).toBe("working");
  });

  it("puts approvals, questions and failures under needs you", () => {
    expect(threadAttentionBucket({ ...idle, hasPendingApprovals: true }, NOW)).toBe("needsYou");
    expect(threadAttentionBucket({ ...idle, hasPendingUserInput: true }, NOW)).toBe("needsYou");
    expect(threadAttentionBucket({ ...idle, runtime: runtime("failed") }, NOW)).toBe("needsYou");
  });

  it("counts a result finished after the last visit as done, and drops it once opened", () => {
    expect(threadAttentionBucket({ ...idle, lastVisitedAt: "2026-12-18T10:04:00.000Z" }, NOW)).toBe(
      "done",
    );
    expect(threadAttentionBucket(idle, NOW)).toBeNull();
  });

  it("leaves out settled and snoozed threads unless they work", () => {
    const unread = { ...idle, lastVisitedAt: "2026-12-18T10:04:00.000Z" };
    const settled = { settledOverride: "settled" as const };
    const snoozed = {
      snoozedAt: "2026-12-18T10:30:00.000Z",
      snoozedUntil: "2026-12-19T09:00:00.000Z",
    };
    expect(threadAttentionBucket({ ...unread, ...settled }, NOW)).toBeNull();
    expect(threadAttentionBucket({ ...unread, ...snoozed }, NOW)).toBeNull();
    expect(
      threadAttentionBucket({ ...idle, ...settled, hasPendingApprovals: true }, NOW),
    ).toBeNull();
    expect(threadAttentionBucket({ ...idle, ...settled, runtime: runtime("running") }, NOW)).toBe(
      "working",
    );
    // A snooze that has ended no longer hides the result.
    expect(threadAttentionBucket({ ...unread, ...snoozed }, "2026-12-19T10:00:00.000Z")).toBe(
      "done",
    );
  });

  it("counts a thread blocked on another thread as waiting", () => {
    expect(
      threadAttentionBucket(
        { ...idle, runtime: runtime("running"), blockedOnThreadWait: true },
        NOW,
      ),
    ).toBe("waiting");
  });

  it("leaves out work on a machine that is offline", () => {
    expect(
      threadAttentionBucket(
        {
          ...idle,
          runtime: runtime("running"),
          connectionPhase: "offline",
        },
        NOW,
      ),
    ).toBeNull();
  });
});

describe("summarizeThreadAttention", () => {
  it("keeps input order inside each bucket", () => {
    const a = { ...idle, id: "a", runtime: runtime("running") };
    const b = { ...idle, id: "b", hasPendingApprovals: true };
    const c = { ...idle, id: "c", runtime: runtime("running") };
    const summary = summarizeThreadAttention([a, b, c, { ...idle, id: "d" }], NOW);
    expect(summary.working.map((thread) => thread.id)).toEqual(["a", "c"]);
    expect(summary.needsYou.map((thread) => thread.id)).toEqual(["b"]);
    expect(summary.done).toEqual([]);
  });
});
