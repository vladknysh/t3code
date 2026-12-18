import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyRouteTarget,
  closePane,
  closeTab,
  createPaneLayout,
  insertTab,
  listPanes,
  neighborPane,
  paneRects,
  paneTabKey,
  replaceTab,
  type PaneLayout,
  type PaneTab,
} from "./paneLayout";

const thread = (id: string): PaneTab => ({
  kind: "server",
  threadRef: scopeThreadRef("env" as EnvironmentId, id as ThreadId),
});

const tabsOf = (layout: PaneLayout) =>
  listPanes(layout.root).map((pane) => ({
    id: pane.id,
    tabs: pane.tabs.map((tab) => paneTabKey(tab).split(":").at(-1)),
    active: pane.active,
  }));

/** a | (b over c), focused on c. */
function threePanes(): PaneLayout {
  let layout = applyRouteTarget(createPaneLayout("p1"), thread("a"));
  layout = applyRouteTarget(layout, thread("b"), { dir: "row", newPaneId: "p2" });
  return applyRouteTarget(layout, thread("c"), { dir: "column", newPaneId: "p3" });
}

describe("applyRouteTarget", () => {
  it("replaces the focused pane's tab, focuses a pane that already shows the thread, and splits on request", () => {
    let layout = applyRouteTarget(createPaneLayout("p1"), thread("a"));
    layout = applyRouteTarget(layout, thread("b"));
    expect(tabsOf(layout)).toEqual([{ id: "p1", tabs: ["b"], active: 0 }]);

    layout = threePanes();
    expect(tabsOf(layout).map((pane) => pane.tabs)).toEqual([["a"], ["b"], ["c"]]);
    expect(layout.focusedPaneId).toBe("p3");

    // Navigating to a thread on screen moves focus there instead of showing it twice.
    const refocused = applyRouteTarget(layout, thread("a"), { dir: "row", newPaneId: "p4" });
    expect(refocused.focusedPaneId).toBe("p1");
    expect(listPanes(refocused.root)).toHaveLength(3);
  });

  it("stops splitting at four panes and replaces the focused tab instead", () => {
    let layout = threePanes();
    layout = applyRouteTarget(layout, thread("d"), { dir: "row", newPaneId: "p4" });
    layout = applyRouteTarget(layout, thread("e"), { dir: "row", newPaneId: "p5" });
    expect(listPanes(layout.root).map((pane) => pane.id)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(tabsOf(layout).find((pane) => pane.id === "p4")?.tabs).toEqual(["e"]);
  });
});

describe("closing", () => {
  it("collapses the split and hands focus to the sibling", () => {
    const layout = closePane(threePanes(), "p3");
    expect(tabsOf(layout).map((pane) => pane.id)).toEqual(["p1", "p2"]);
    expect(layout.focusedPaneId).toBe("p2");
    expect(layout.root.kind === "split" && layout.root.second.kind).toBe("pane");
  });

  it("keeps the last pane, empty, and moves the active tab when closing it", () => {
    let layout = insertTab(threePanes(), "p3", thread("side"));
    expect(tabsOf(layout).at(-1)).toEqual({ id: "p3", tabs: ["c", "side"], active: 1 });
    layout = closeTab(layout, "p3", 1);
    expect(tabsOf(layout).at(-1)).toEqual({ id: "p3", tabs: ["c"], active: 0 });

    const single = applyRouteTarget(createPaneLayout("p1"), thread("a"));
    expect(tabsOf(closeTab(single, "p1", 0))).toEqual([{ id: "p1", tabs: [], active: 0 }]);
  });

  it("drops a promoted draft's tab when its thread is already open elsewhere", () => {
    const draft: PaneTab = { kind: "draft", draftId: "d1" as never };
    let layout = applyRouteTarget(threePanes(), draft);
    expect(tabsOf(layout).at(-1)?.tabs).toEqual(["d1"]);
    layout = replaceTab(layout, paneTabKey(draft), thread("a"));
    expect(listPanes(layout.root).map((pane) => pane.id)).toEqual(["p1", "p2"]);
  });
});

describe("splitPane", () => {
  it("evens out a row of panes", () => {
    let layout = applyRouteTarget(createPaneLayout("p1"), thread("a"));
    layout = applyRouteTarget(layout, thread("b"), { dir: "row", newPaneId: "p2" });
    layout = applyRouteTarget(layout, thread("c"), { dir: "row", newPaneId: "p3" });
    expect(paneRects(layout.root).map(({ rect }) => Math.round(rect.w * 3))).toEqual([1, 1, 1]);
  });
});

describe("neighborPane", () => {
  it("moves across seams by direction", () => {
    const { root } = threePanes();
    expect(neighborPane(root, "p1", "right")).toBe("p2");
    expect(neighborPane(root, "p3", "up")).toBe("p2");
    expect(neighborPane(root, "p3", "left")).toBe("p1");
    expect(neighborPane(root, "p1", "left")).toBeNull();
  });
});
