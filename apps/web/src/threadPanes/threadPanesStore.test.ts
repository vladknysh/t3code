import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { SpaceView } from "@t3tools/shared/sidebarSpaces";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { useUiStateStore } from "../uiStateStore";
import { createPaneLayout, listPanes, paneTabKey, type PaneTab } from "./paneLayout";
import {
  isOpenInSpacePanes,
  markSpaceSwitchFollowsRoute,
  requestSplit,
  syncRouteTarget,
  useThreadPanesStore,
} from "./threadPanesStore";

const thread = (id: string): PaneTab => ({
  kind: "server",
  threadRef: scopeThreadRef("env" as EnvironmentId, id as ThreadId),
});

const openThreads = () =>
  listPanes(useThreadPanesStore.getState().layout.root).map((pane) =>
    pane.tabs.map((tab) => paneTabKey(tab).split(":").at(-1)),
  );

const switchView = (view: SpaceView) => useUiStateStore.setState({ sidebarSpaceView: view });

describe("panes per Space", () => {
  beforeEach(() => {
    useUiStateStore.setState({ sidebarSpaceView: "space-a" });
    useThreadPanesStore.setState({
      layout: createPaneLayout("pane-start"),
      layoutsBySpace: {},
      layoutView: "space-a",
      routeChange: null,
      pendingSplit: null,
    });
  });

  it("restores each Space's own split when switching back", () => {
    syncRouteTarget(thread("a1"));
    requestSplit("row");
    syncRouteTarget(thread("a2"));
    expect(openThreads()).toEqual([["a1"], ["a2"]]);

    switchView("space-b");
    expect(openThreads()).toEqual([[]]);
    syncRouteTarget(thread("b1"));

    switchView("space-a");
    expect(openThreads()).toEqual([["a1"], ["a2"]]);
    switchView("space-b");
    expect(openThreads()).toEqual([["b1"]]);
  });

  it("opens a thread from another Space there, leaving this Space's panes as they were", () => {
    syncRouteTarget(thread("a1"));
    // A palette pick of b1 lands in the focused pane first, then the sidebar follows it.
    syncRouteTarget(thread("b1"));
    expect(isOpenInSpacePanes(paneTabKey(thread("b1")))).toBe(false);
    markSpaceSwitchFollowsRoute(paneTabKey(thread("b1")));
    switchView("space-b");
    expect(openThreads()).toEqual([["b1"]]);

    switchView("space-a");
    expect(openThreads()).toEqual([["a1"]]);
  });

  it("keeps the Space when focus moves to a pane already open here", () => {
    syncRouteTarget(thread("a1"));
    requestSplit("row");
    syncRouteTarget(thread("x1"));
    // Click a1's pane, then x1's again: x1 was already here, so the Space must stay.
    syncRouteTarget(thread("a1"));
    syncRouteTarget(thread("x1"));
    expect(isOpenInSpacePanes(paneTabKey(thread("x1")))).toBe(true);
  });

  it("keeps the panes when the view becomes all", () => {
    syncRouteTarget(thread("a1"));
    switchView("all");
    expect(openThreads()).toEqual([["a1"]]);
    switchView("space-b");
    switchView("space-a");
    expect(openThreads()).toEqual([["a1"]]);
  });
});
