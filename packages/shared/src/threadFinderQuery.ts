import { foldSearchQuery } from "./paletteSearch.ts";

/**
 * The thread finder's typed filters, shared by the command palette and the
 * agents' `t3_thread_search`, so a query means the same thing to both:
 * `in:<project>`, `on:<machine>`, `pr:<number>`, `is:working|settled|pinned`.
 */
const THREAD_FINDER_STATUSES = ["working", "settled", "pinned"] as const;
export type ThreadFinderStatus = (typeof THREAD_FINDER_STATUSES)[number];

export interface ThreadFinderFilters {
  /** `in:` — part of a project name. */
  readonly project?: string;
  /** `on:` — part of a machine name. */
  readonly machine?: string;
  /** `pr:` — a pull request number. */
  readonly pullRequest?: number;
  /** `is:` — every listed status must hold. */
  readonly statuses?: ReadonlyArray<ThreadFinderStatus>;
}

export interface ParsedThreadFinderQuery {
  /** The query without filter tokens: what ranking and message search see. */
  readonly text: string;
  readonly filters: ThreadFinderFilters;
}

/** What a thread must tell the filters about itself. */
export interface ThreadFinderFilterSubject {
  readonly projectTitle: string | null;
  /** The machine's name; null when unknown or with a single environment. */
  readonly environmentLabel: string | null;
  readonly pullRequestNumbers: ReadonlyArray<number>;
  readonly working: boolean;
  readonly settled: boolean;
  readonly pinned: boolean;
}

// A token starts a word: `in:t3-ideas`, `on:"Mac mini"`. Values in quotes may hold spaces.
const FILTER_TOKEN = /(^|\s)(in|on|pr|is):(?:"([^"]*)"|([^\s"]\S*))/gi;

const folded = (value: string | null) => (value === null ? "" : foldSearchQuery(value));
const namesAny = (names: ReadonlyArray<string> | undefined, value: string) =>
  names === undefined || names.some((name) => folded(name).includes(folded(value)));

/**
 * Splits filter tokens out of a query. Unknown values stay text, and with
 * `known` names, an `in:` or `on:` that names no project or machine stays text
 * too, so a search for `on:click` still finds the code it mentions.
 */
export function parseThreadFinderQuery(
  query: string,
  known?: { readonly projects?: ReadonlyArray<string>; readonly machines?: ReadonlyArray<string> },
): ParsedThreadFinderQuery {
  let project: string | undefined;
  let machine: string | undefined;
  let pullRequest: number | undefined;
  const statuses: ThreadFinderStatus[] = [];
  const text = query.replace(
    FILTER_TOKEN,
    (whole, lead: string, rawKey: string, quoted?: string, bare?: string) => {
      const key = rawKey.toLowerCase();
      const value = (quoted ?? bare ?? "").trim();
      if (value.length === 0) return whole;
      if (key === "pr") {
        const number = Number(value.replace(/^#/, ""));
        if (!Number.isInteger(number) || number <= 0) return whole;
        pullRequest = number;
      } else if (key === "is") {
        const status = THREAD_FINDER_STATUSES.find((each) => each === value.toLowerCase());
        if (!status) return whole;
        if (!statuses.includes(status)) statuses.push(status);
      } else if (key === "in") {
        if (!namesAny(known?.projects, value)) return whole;
        project = value;
      } else {
        if (!namesAny(known?.machines, value)) return whole;
        machine = value;
      }
      return lead;
    },
  );
  return {
    text: text.replace(/\s+/g, " ").trim(),
    filters: {
      ...(project === undefined ? {} : { project }),
      ...(machine === undefined ? {} : { machine }),
      ...(pullRequest === undefined ? {} : { pullRequest }),
      ...(statuses.length === 0 ? {} : { statuses }),
    },
  };
}

export function hasThreadFinderFilters(filters: ThreadFinderFilters): boolean {
  return (
    filters.project !== undefined ||
    filters.machine !== undefined ||
    filters.pullRequest !== undefined ||
    (filters.statuses?.length ?? 0) > 0
  );
}

/** Whether a thread passes the filters; names match on any part, accents and case ignored. */
export function matchesThreadFinderFilters(
  thread: ThreadFinderFilterSubject,
  filters: ThreadFinderFilters,
): boolean {
  if (
    filters.project !== undefined &&
    !folded(thread.projectTitle).includes(folded(filters.project))
  )
    return false;
  if (
    filters.machine !== undefined &&
    !folded(thread.environmentLabel).includes(folded(filters.machine))
  )
    return false;
  if (filters.pullRequest !== undefined && !thread.pullRequestNumbers.includes(filters.pullRequest))
    return false;
  return (filters.statuses ?? []).every((status) => thread[status]);
}
