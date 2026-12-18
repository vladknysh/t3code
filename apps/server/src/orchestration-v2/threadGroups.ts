// oxlint-disable effecttsgo/node-builtin-import -- newGroupFor is a pure synchronous helper that mints the group id with randomUUID
import { graphemeSegmenter } from "../utils/graphemePrefix.ts";
import * as NodeCrypto from "node:crypto";

import {
  isListedThreadLineage,
  threadStarterId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ThreadShell,
  type ThreadGroup,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

const NAME_MAX_LENGTH = 80;

/** A thread title as a group name: one line, within the length limit, never empty. */
const groupName = (title: string) => {
  const kept: string[] = [];
  let length = 0;
  let next = "";
  // Cut between grapheme clusters so a flag, joined emoji, or accented letter stays whole.
  for (const { segment } of graphemeSegmenter().segment(
    title.replace(/[\p{Cc}\s]+/gu, " ").trim(),
  )) {
    if (length + segment.length > NAME_MAX_LENGTH) {
      next = segment;
      break;
    }
    kept.push(segment);
    length += segment.length;
  }
  // Segmenter splits some dependent vowel signs (Myanmar ါ) off their letter; drop the letter too.
  while (kept.length > 0 && /^\p{M}/u.test(next)) next = kept.pop() ?? "";
  return kept.join("").trim() || "Thread group";
};

/** False for a thread that thread lists show under another thread or run, so it shares no group. */
export const canShareGroup = (
  thread: Pick<OrchestrationV2ThreadShell, "lineage" | "delegatedFrom" | "workflowRun">,
) =>
  isListedThreadLineage(thread.lineage) &&
  thread.delegatedFrom == null &&
  thread.workflowRun == null;

/**
 * A new group for an ungrouped thread and the thread it just launched or forked, named after it.
 * Undefined unless the thread can share a group. The id is new each time, so a thread the user
 * took out of a group never rejoins the threads it left there.
 */
export const newGroupFor = (
  thread: Pick<OrchestrationV2ThreadShell, "title" | "lineage" | "delegatedFrom" | "workflowRun">,
): ThreadGroup | undefined =>
  canShareGroup(thread)
    ? { id: NodeCrypto.randomUUID(), name: groupName(thread.title) }
    : undefined;

type StarterCandidate = Pick<
  OrchestrationV2AppThread,
  "id" | "launchedBy" | "lineage" | "deletedAt" | "group"
>;

// Starter chains are short; a longer one is a loop the visited set has not closed yet.
const MAX_STARTER_CHAIN = 1000;

/**
 * Why `threadId` cannot nest under `starterId`, or null when it can. `find` reads a thread on this
 * machine, so a starter elsewhere reads as missing. The starter must share the thread's group
 * (`groupId`), since nesting shows only inside a group. Walking up from the starter must not reach
 * `threadId`, or the two would nest under each other.
 */
export const starterProblem = Effect.fnUntraced(function* <E, R>(
  threadId: ThreadId,
  starterId: ThreadId,
  find: (id: ThreadId) => Effect.Effect<StarterCandidate | null, E, R>,
  groupId: string | null,
) {
  if (starterId === threadId) return "A thread cannot nest under itself.";
  const starter = yield* find(starterId);
  if (starter === null || starter.deletedAt !== null)
    return `Thread ${starterId} is not on this machine. A thread nests only under a thread on its own machine.`;
  if (!isListedThreadLineage(starter.lineage))
    return `Thread ${starterId} is not listed in the sidebar, so nothing can nest under it.`;
  if ((starter.group?.id ?? null) !== groupId)
    return `Thread ${starterId} is in another thread group. A thread nests only under a thread in its own group; move it into that group first.`;
  const seen = new Set<ThreadId>([starterId]);
  for (let next = threadStarterId(starter); next !== null;) {
    if (next === threadId)
      return `Thread ${starterId} is nested under ${threadId}, so ${threadId} cannot nest under it.`;
    if (seen.has(next) || seen.size > MAX_STARTER_CHAIN)
      return `The threads above ${starterId} already nest in a loop.`;
    seen.add(next);
    const ancestor = yield* find(next);
    next = ancestor === null ? null : threadStarterId(ancestor);
  }
  return null;
});
