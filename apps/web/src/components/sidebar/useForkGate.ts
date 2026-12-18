import type { ForkGateReleaseInput, ForkGateStatus } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironmentQuery } from "~/state/query";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { toastManager } from "../ui/toast";

/** The next release step a person can take from this state, if any. */
export type ForkGateAction = ForkGateReleaseInput["action"] | null;

function nextForkGateAction(status: ForkGateStatus): ForkGateAction {
  switch (status.state) {
    case "update-ready":
      return "sync";
    case "awaiting-approval": {
      // A passed check nobody approved yet waits for approval, not for another check.
      const record = status.latestVerify;
      if (record?.ok === true && record.sha !== status.approved && record.approval === undefined) {
        return "approve";
      }
      return status.canBuild ? "verify" : null;
    }
    case "blocked":
      return status.canBuild ? "verify" : null;
    default:
      return null;
  }
}

/**
 * Vlad's fork release gate on the primary machine, shared by the sidebar shield button and the
 * command palette. `status` is null until it loads and `state: "off"` on machines without a gate,
 * where the stock update button shows instead.
 */
export function useForkGate() {
  const gt = useGT();
  const environmentId = usePrimaryEnvironmentId();
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.forkGateStatus({ environmentId, input: {} }),
  );
  const command = useAtomCommand(serverEnvironment.forkGateRelease, {
    label: "fork gate release",
  });
  const status = query.data;
  const { refresh } = query;
  const running = status?.state === "verifying" || status?.state === "syncing";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer: a run reports only through files on the server, so poll its status while one is going.
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(refresh, 15_000);
    return () => clearInterval(timer);
  }, [running, refresh]);

  const action = status ? nextForkGateAction(status) : null;
  const syncQuestion = gt`Install the approved build on every machine? T3 Code restarts.`;

  /** Takes the next release step. Sync asks first: it restarts T3 Code on every machine. */
  const runAction = async () => {
    if (environmentId === null || status === null || action === null) return;
    if (action === "sync") {
      const confirmed = (await requestConfirmDialog(syncQuestion)) ?? window.confirm(syncQuestion);
      if (!confirmed) return;
    }
    const record = status.latestVerify;
    const input: ForkGateReleaseInput =
      action === "approve" && record !== null
        ? { action, sha: record.sha }
        : action === "verify"
          ? { action, upstream: true }
          : { action: "sync" };
    const result = await command({ environmentId, input });
    refresh();
    if (result._tag === "Success") toastManager.add({ type: "info", title: result.value.message });
  };
  return { status, action, runAction };
}

export type ForkGate = ReturnType<typeof useForkGate>;
