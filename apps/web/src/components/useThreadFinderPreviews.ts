import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  OrchestrationV2ThreadPreview,
  ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { threadPreviewsRead } from "../state/orchestration";
import { useAtomCommand } from "../state/use-atom-command";

interface PreviewState {
  /** Threads already asked about this palette session, answered or not. */
  readonly asked: ReadonlySet<string>;
  readonly previews: ReadonlyMap<string, OrchestrationV2ThreadPreview>;
}

const EMPTY: PreviewState = { asked: new Set(), previews: new Map() };

/**
 * The last message of each thread row the palette shows, keyed by scoped thread key.
 * Asks each environment once per palette session for the rows it has not asked about,
 * so typing only fetches the rows that newly appear, never the whole thread list.
 */
export function useThreadFinderPreviews(
  refs: ReadonlyArray<ScopedThreadRef>,
): ReadonlyMap<string, OrchestrationV2ThreadPreview> {
  const readPreviews = useAtomCommand(threadPreviewsRead, { reportFailure: false });
  const [state, setState] = useState(EMPTY);
  const missing = refs.filter((ref) => !state.asked.has(scopedThreadKey(ref)));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for the previews of rows that newly appear in the list
  useEffect(() => {
    if (missing.length === 0) return;
    // oxlint-disable-next-line react/set-state-in-effect -- Marks the rows as asked in the same commit that sends the request, so the next render does not ask again.
    setState((current) => ({
      ...current,
      asked: new Set([...current.asked, ...missing.map(scopedThreadKey)]),
    }));
    const byEnvironment = new Map<EnvironmentId, ThreadId[]>();
    for (const ref of missing) {
      byEnvironment.set(ref.environmentId, [
        ...(byEnvironment.get(ref.environmentId) ?? []),
        ref.threadId,
      ]);
    }
    for (const [environmentId, threadIds] of byEnvironment) {
      void readPreviews({ environmentId, input: { threadIds } }).then((result) => {
        // An older server lacks the method; rows then keep their project line.
        if (result._tag === "Failure") return;
        setState((current) => {
          const previews = new Map(current.previews);
          for (const threadId of threadIds) {
            const preview = result.value[threadId];
            if (preview) previews.set(scopedThreadKey({ environmentId, threadId }), preview);
          }
          return { ...current, previews };
        });
      });
    }
  }, [missing, readPreviews]);

  return state.previews;
}
