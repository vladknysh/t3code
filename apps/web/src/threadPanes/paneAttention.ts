import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";

/**
 * Why a pane wants the user. `approval` and `input` block the agent and show on every pane, the
 * focused one too, until answered. `failed` and `done` mean "this finished while you looked
 * elsewhere" and only show on a pane without focus, until it gets focus.
 */
export type PaneAttention = "approval" | "input" | "failed" | "done";

export type PaneAttentionShell = Pick<
  EnvironmentThreadShell,
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "pendingSubagentRequest"
  | "pendingGuestMessageCount"
  | "runtime"
  | "blockedOnThreadWait"
  | "connectionPhase"
  | "remoteWorking"
  | "latestRun"
>;

export function resolvePaneAttention(
  shell: PaneAttentionShell | null,
  seenAt: number | undefined,
  focused: boolean,
): PaneAttention | null {
  if (shell === null) return null;
  const status = resolveThreadListStatus(shell);
  if (status === "approval") return "approval";
  if (status === "input" || status === "request") return "input";
  if (focused || seenAt === undefined) return null;
  const run = shell.latestRun;
  const completedAt = run?.completedAt ? Date.parse(run.completedAt) : Number.NaN;
  if (Number.isNaN(completedAt) || completedAt <= seenAt) return null;
  if (
    run?.status === "interrupted" ||
    run?.status === "cancelled" ||
    run?.status === "rolled_back"
  ) {
    return null;
  }
  return run?.status === "failed" || status === "failed" ? "failed" : "done";
}

/** Blocked panes come before finished ones when jumping to the next pane that wants the user. */
export function paneAttentionRank(attention: PaneAttention | null): number {
  return attention === "approval" || attention === "input" ? 2 : attention === null ? 0 : 1;
}
