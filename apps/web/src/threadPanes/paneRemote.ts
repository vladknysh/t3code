import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId, type PaneLayoutSnapshot } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import { connectionAtomRuntime } from "../connection/runtime";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { useUiStateStore } from "../uiStateStore";
import { applyPaneIntent } from "./paneActions";
import { activeTab, listPanes, type PaneLayout } from "./paneLayout";
import { useThreadPanesStore } from "./threadPanesStore";

/**
 * Lets agents arrange this window's panes through the `t3_panes` MCP tool. The window holds an
 * intent stream open with its own server and reports its layout there; the server hands intents
 * to the window that reported last. Only the primary environment: its MCP server is the one an
 * agent on this machine calls.
 */
const clientId = randomUUID();
// The environment whose intent stream is mounted; only one is at a time.
let streamEnvironmentId: EnvironmentId | null = null;

// Applied in the stream, not from the atom's value, so two intents in one tick both run.
const paneIntents = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:panes:intents",
  tag: WS_METHODS.subscribePaneIntents,
  idleTtlMs: 0,
  transform: (stream) =>
    stream.pipe(
      Stream.tap(({ intent }) =>
        Effect.sync(() => {
          if (streamEnvironmentId !== null) applyPaneIntent(streamEnvironmentId, intent);
        }),
      ),
    ),
});

const reportPanes = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:panes:report",
  tag: WS_METHODS.panesReport,
});

function snapshot(
  state: {
    readonly layout: PaneLayout;
    readonly zoomed: boolean;
    readonly layoutView: string | null;
    readonly layoutsBySpace: Readonly<Record<string, PaneLayout>>;
  },
  environmentId: EnvironmentId,
): PaneLayoutSnapshot {
  return {
    panes: paneSnapshots(state.layout, environmentId),
    zoomed: state.zoomed,
    view: useUiStateStore.getState().sidebarSpaceView,
    ...(state.layoutView === null ? {} : { space: state.layoutView }),
    otherSpaces: Object.entries(state.layoutsBySpace)
      .filter(([space]) => space !== state.layoutView)
      .map(([space, layout]) => ({ space, panes: paneSnapshots(layout, environmentId) })),
  };
}

function paneSnapshots(layout: PaneLayout, environmentId: EnvironmentId) {
  return listPanes(layout.root).map((pane) => {
    const threadIds = pane.tabs.flatMap((tab) =>
      tab.kind === "server" && tab.threadRef.environmentId === environmentId
        ? [tab.threadRef.threadId]
        : [],
    );
    const active = activeTab(pane);
    return {
      threadIds,
      activeThreadId:
        active?.kind === "server" && active.threadRef.environmentId === environmentId
          ? active.threadRef.threadId
          : null,
      focused: pane.id === layout.focusedPaneId,
    };
  });
}

/** Starts the intent stream and layout reports; returns the stop function. */
export function startPaneRemote(): () => void {
  let environmentId: EnvironmentId | null = null;
  let unmount: (() => void) | null = null;
  let reportTimer: ReturnType<typeof setTimeout> | null = null;

  const report = () => {
    if (reportTimer !== null) clearTimeout(reportTimer);
    reportTimer = setTimeout(() => {
      reportTimer = null;
      if (environmentId === null) return;
      void runAtomCommand(appAtomRegistry, reportPanes, {
        environmentId,
        input: { clientId, layout: snapshot(useThreadPanesStore.getState(), environmentId) },
      });
    }, 250);
  };

  const follow = (next: EnvironmentId | null) => {
    if (next === environmentId) return;
    unmount?.();
    unmount = null;
    environmentId = next;
    streamEnvironmentId = next;
    if (next === null) return;
    const atom = paneIntents({ environmentId: next, input: { clientId } });
    const stopMount = appAtomRegistry.mount(atom);
    const stopListen = appAtomRegistry.subscribe(atom, () => {});
    unmount = () => {
      stopListen();
      stopMount();
    };
    report();
  };

  const stopEnvironment = appAtomRegistry.subscribe(primaryEnvironmentIdAtom, follow, {
    immediate: true,
  });
  const stopStore = useThreadPanesStore.subscribe((state, previous) => {
    if (
      state.layout !== previous.layout ||
      state.zoomed !== previous.zoomed ||
      state.layoutsBySpace !== previous.layoutsBySpace
    ) {
      report();
    }
  });
  // Agents read which Space each window shows (t3_space_list), "all" and the Inbox included.
  const stopView = useUiStateStore.subscribe((state, previous) => {
    if (state.sidebarSpaceView !== previous.sidebarSpaceView) report();
  });
  // The window the user works in is the one agents should arrange.
  window.addEventListener("focus", report);
  return () => {
    stopEnvironment();
    stopStore();
    stopView();
    window.removeEventListener("focus", report);
    if (reportTimer !== null) clearTimeout(reportTimer);
    unmount?.();
    streamEnvironmentId = null;
  };
}
