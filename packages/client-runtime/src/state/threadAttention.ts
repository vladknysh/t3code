import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
  type ThreadListStatus,
} from "./threadStatus.ts";
import { effectiveSnoozed, type ThreadSnoozeShell } from "./threadSettled.ts";

/**
 * What a listed thread asks of the user right now. The sidebar footer count and the
 * `t3_thread_attention` MCP tool both bucket threads with these rules, so a person and an agent
 * asking "what's running?" get the same answer.
 */
export const THREAD_ATTENTION_BUCKETS = ["needsYou", "done", "working"] as const;
export type ThreadAttentionBucket = (typeof THREAD_ATTENTION_BUCKETS)[number];

const NEEDS_YOU: ReadonlySet<ThreadListStatus> = new Set([
  "approval",
  "input",
  "action",
  "request",
  "failed",
  "limited",
]);

export type ThreadAttentionInput = ThreadListRowStatusInput &
  ThreadSnoozeShell & { readonly settledOverride?: "settled" | "active" | null };

/**
 * The thread's bucket, from the same status its sidebar row shows. Null for threads that ask
 * nothing: read results, threads waiting on another thread or a PR watch, and offline machines.
 * Settled and snoozed threads were put away on purpose, so they only count while they work; a
 * snoozed thread that raises its hand is awake again (`effectiveSnoozed`) and counts as usual.
 */
export function threadAttentionBucket(
  thread: ThreadAttentionInput,
  now: string,
): ThreadAttentionBucket | null {
  const status = resolveThreadListRowStatus(thread);
  if (status === "preparing" || status === "working") return "working";
  if (thread.settledOverride === "settled" || effectiveSnoozed(thread, { now })) return null;
  if (NEEDS_YOU.has(status)) return "needsYou";
  // A row shows Done only when nothing outranks it, so only a ready thread counts as done.
  return status === "ready" && hasUnseenCompletion(thread) ? "done" : null;
}

export type ThreadAttentionSummary<T> = {
  readonly [Bucket in ThreadAttentionBucket]: ReadonlyArray<T>;
};

/** Splits threads into buckets, keeping each bucket in the input order. */
export function summarizeThreadAttention<T extends ThreadAttentionInput>(
  threads: Iterable<T>,
  now: string,
): ThreadAttentionSummary<T> {
  const summary = { needsYou: [] as T[], done: [] as T[], working: [] as T[] };
  for (const thread of threads) {
    const bucket = threadAttentionBucket(thread, now);
    if (bucket !== null) summary[bucket].push(thread);
  }
  return summary;
}
