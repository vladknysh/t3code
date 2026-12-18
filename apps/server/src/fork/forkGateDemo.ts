/**
 * Fixture states for the fork gate button, so a demo or test instance shows every state without
 * a real build. Start the server with T3CODE_FORK_GATE_DEMO=<state>; release actions then run
 * nothing and say so.
 */
import type { ForkGateStatus, ForkGateVerifyRecord } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export const DemoState = Schema.Literals([
  "verifying",
  "update-ready",
  "blocked",
  "awaiting-approval",
  "up-to-date",
]);
type DemoState = typeof DemoState.Type;

const NIGHTLY = { tag: "v0.1.17-nightly.20261218.6431", sha: "6da2eccc26c1" };
const CANDIDATE = "8f3a0c1d2e4b";
const INSTALLED = "4c679dbf9eb4";

const checks = (failedAt: number | null): ForkGateVerifyRecord["checks"] =>
  [
    ["Merge official nightly", 3],
    ["Install", 21],
    ["Lint and typecheck", 44],
    ["Tests", 312],
    ["Desktop app builds", 95],
    ["Migrates a copy of the real database", 19],
  ].flatMap(([name, seconds], index) =>
    failedAt !== null && index > failedAt
      ? []
      : [
          {
            name: String(name),
            seconds: Number(seconds),
            ok: index !== failedAt,
            ...(index === failedAt
              ? { tail: "FAIL apps/server/src/demo.test.ts > keeps nested threads (3 tests)" }
              : {}),
          },
        ],
  );

const record = (ok: boolean): ForkGateVerifyRecord => ({
  sha: CANDIDATE,
  version: "0.1.18-nightly.20261218.21150",
  upstream: NIGHTLY,
  checks: checks(ok ? null : 3),
  ok,
  at: "2026-12-18T21:40:00.000Z",
  ...(ok ? { approval: { at: "2026-12-18T21:42:00.000Z" } } : {}),
});

export function demoStatus(state: DemoState): ForkGateStatus {
  const base: ForkGateStatus = {
    state,
    canBuild: true,
    demo: true,
    installed: { sha: INSTALLED, version: "0.1.18-nightly.20261218.21141" },
    approved: INSTALLED,
    main: CANDIDATE,
    upstream: NIGHTLY,
    latestVerify: null,
    run: null,
  };
  switch (state) {
    case "verifying":
      return {
        ...base,
        run: { kind: "verify", step: "Tests", startedAt: "2026-12-18T21:31:00.000Z" },
      };
    case "update-ready":
      return { ...base, approved: CANDIDATE, latestVerify: record(true) };
    case "blocked":
      return { ...base, latestVerify: record(false) };
    case "awaiting-approval":
      return base;
    case "up-to-date":
      return {
        ...base,
        approved: CANDIDATE,
        installed: { sha: CANDIDATE, version: "0.1.18-nightly.20261218.21150" },
        latestVerify: record(true),
      };
  }
}
