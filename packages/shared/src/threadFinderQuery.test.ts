import { describe, expect, it } from "vite-plus/test";

import { matchesThreadFinderFilters, parseThreadFinderQuery } from "./threadFinderQuery.ts";

describe("parseThreadFinderQuery", () => {
  it("takes filter tokens out of the text and keeps the rest", () => {
    expect(parseThreadFinderQuery('icons in:ideas on:"mac mini" pr:#412 is:working')).toEqual({
      text: "icons",
      filters: { project: "ideas", machine: "mac mini", pullRequest: 412, statuses: ["working"] },
    });
  });

  it("leaves unknown, incomplete or unclosed tokens as text", () => {
    expect(parseThreadFinderQuery('is:done pr:abc in: login on:"Mac')).toEqual({
      text: 'is:done pr:abc in: login on:"Mac',
      filters: {},
    });
    expect(parseThreadFinderQuery("login:in:app").filters).toEqual({});
  });

  it("keeps `in:` and `on:` as text when they name no known project or machine", () => {
    const known = { projects: ["t3-ideas"], machines: ["Vladyslav's Mac mini"] };
    expect(parseThreadFinderQuery("on:click handler", known)).toEqual({
      text: "on:click handler",
      filters: {},
    });
    expect(parseThreadFinderQuery("in:ideas on:mini", known).filters).toEqual({
      project: "ideas",
      machine: "mini",
    });
  });
});

describe("matchesThreadFinderFilters", () => {
  const thread = {
    projectTitle: "T3 Ideas",
    environmentLabel: "Vladyslav's Mac mini",
    pullRequestNumbers: [7],
    working: true,
    settled: false,
    pinned: false,
  };
  const matches = (query: string) =>
    matchesThreadFinderFilters(thread, parseThreadFinderQuery(query).filters);

  it("needs every filter to hold", () => {
    expect(matches("in:ideas on:MINI pr:7 is:working")).toBe(true);
    expect(matches("is:working is:settled")).toBe(false);
    expect(matches("pr:8")).toBe(false);
    expect(matches("on:laptop")).toBe(false);
  });
});
