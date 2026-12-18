import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";

import { parseThreadFinderQuery } from "@t3tools/shared/threadFinderQuery";

import {
  applyThreadFinder,
  projectGroupScope,
  threadPreviewRefs,
  withThreadPreviews,
  type ThreadFinderFacts,
} from "./threadFinder";

const laptop = EnvironmentId.make("laptop");
const mini = EnvironmentId.make("mini");
const app = ProjectId.make("app");
const appOnMini = ProjectId.make("app-mini");
const docs = ProjectId.make("docs");

const facts = (overrides: Partial<ThreadFinderFacts> = {}): ThreadFinderFacts => ({
  environmentId: laptop,
  id: ThreadId.make("thread"),
  projectId: app,
  parentThreadId: null,
  projectTitle: "T3 Ideas",
  environmentLabel: "Vladyslav's Mac mini",
  pullRequestNumbers: [],
  working: false,
  settled: false,
  pinned: false,
  ...overrides,
});

describe("applyThreadFinder", () => {
  const rows = [
    { value: "a", threadFinder: facts({ id: ThreadId.make("a"), working: true }) },
    { value: "b", threadFinder: facts({ id: ThreadId.make("b"), projectId: docs }) },
    { value: "c", threadFinder: facts({ id: ThreadId.make("c"), pullRequestNumbers: [7] }) },
    { value: "action" },
  ];
  const scope = projectGroupScope(
    [
      {
        displayName: "app",
        memberProjectRefs: [
          { environmentId: laptop, projectId: app },
          { environmentId: mini, projectId: appOnMini },
        ],
      },
    ],
    { environmentId: mini, projectId: appOnMini },
  );

  it("scopes to every machine's copy of the project and keeps non-thread rows", () => {
    expect(scope?.projectIdsByEnvironment).toEqual({ laptop: [app], mini: [appOnMini] });
    expect(applyThreadFinder(rows, scope, {}).map((row) => row.value)).toEqual([
      "a",
      "c",
      "action",
    ]);
  });

  it("applies filters across every project when unscoped", () => {
    const values = (query: string) =>
      applyThreadFinder(rows, null, parseThreadFinderQuery(query).filters).map((row) => row.value);
    expect(values("is:working")).toEqual(["a", "action"]);
    expect(values("pr:7")).toEqual(["c", "action"]);
    expect(values("on:mini in:ideas")).toEqual(["a", "b", "c", "action"]);
    expect(values("on:laptop")).toEqual(["action"]);
  });
});

describe("thread previews", () => {
  const threadRef = { environmentId: laptop, threadId: ThreadId.make("a") };
  const preview = { role: "user" as const, text: "ship it", updatedAt: "2026-12-18T10:00:00Z" };
  const groups = [
    {
      items: [
        { value: "a", threadRef },
        { value: "hit", threadRef, threadContentMatch: { snippet: "x" } },
        { value: "action" },
      ],
    },
  ];

  it("asks only for thread rows whose second line is free", () => {
    expect(threadPreviewRefs(groups)).toEqual([threadRef]);
  });

  it("puts a preview on its row", () => {
    const previews = new Map([["laptop:a", preview]]);
    expect(withThreadPreviews(groups, previews)[0]?.items).toEqual([
      { value: "a", threadRef, threadPreview: preview },
      groups[0]?.items[1],
      { value: "action" },
    ]);
  });
});
