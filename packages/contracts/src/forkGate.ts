import * as Schema from "effect/Schema";

/**
 * Fork release gate (Vlad's fork only). A fork build reaches a machine only after an agent has
 * verified it against the newest official nightly and approved it. `off` means this machine has
 * no gate set up, and the stock update button shows instead.
 */
export const ForkGateState = Schema.Literals([
  "off",
  "syncing",
  "verifying",
  "update-ready",
  "blocked",
  "awaiting-approval",
  "up-to-date",
]);
export type ForkGateState = typeof ForkGateState.Type;

export const ForkGateNightly = Schema.Struct({ tag: Schema.String, sha: Schema.String });

export const ForkGateCheck = Schema.Struct({
  name: Schema.String,
  ok: Schema.Boolean,
  seconds: Schema.Number,
  /** Last lines of output, for a failed check. */
  tail: Schema.optionalKey(Schema.String),
});

export const ForkGateVerifyRecord = Schema.Struct({
  sha: Schema.String,
  version: Schema.String,
  /** The official nightly merged into this build, if verify merged one. */
  upstream: Schema.NullOr(ForkGateNightly),
  checks: Schema.Array(ForkGateCheck),
  ok: Schema.Boolean,
  at: Schema.String,
  approval: Schema.optionalKey(
    Schema.Struct({ at: Schema.String, override: Schema.optionalKey(Schema.String) }),
  ),
});
export type ForkGateVerifyRecord = typeof ForkGateVerifyRecord.Type;

export const ForkGateRun = Schema.Struct({
  kind: Schema.Literals(["verify", "sync"]),
  step: Schema.String,
  startedAt: Schema.String,
  finishedAt: Schema.optionalKey(Schema.String),
  outcome: Schema.optionalKey(Schema.Literals(["ok", "failed"])),
  reason: Schema.optionalKey(Schema.String),
});

export const ForkGateStatus = Schema.Struct({
  state: ForkGateState,
  /** This machine builds and approves; others only install. */
  canBuild: Schema.Boolean,
  /** Fixture data from T3CODE_FORK_GATE_DEMO: release actions run nothing. */
  demo: Schema.Boolean,
  installed: Schema.NullOr(Schema.Struct({ sha: Schema.String, version: Schema.String })),
  approved: Schema.NullOr(Schema.String),
  main: Schema.NullOr(Schema.String),
  upstream: Schema.NullOr(ForkGateNightly),
  latestVerify: Schema.NullOr(ForkGateVerifyRecord),
  run: Schema.NullOr(ForkGateRun),
});
export type ForkGateStatus = typeof ForkGateStatus.Type;

export const ForkGateReleaseInput = Schema.Union([
  Schema.Struct({ action: Schema.Literal("verify"), upstream: Schema.optionalKey(Schema.Boolean) }),
  Schema.Struct({
    action: Schema.Literal("approve"),
    sha: Schema.String,
    override: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ action: Schema.Literal("sync") }),
]);
export type ForkGateReleaseInput = typeof ForkGateReleaseInput.Type;

export const ForkGateReleaseResult = Schema.Struct({ message: Schema.String });

export class ForkGateError extends Schema.TaggedError<ForkGateError>()("ForkGateError", {
  message: Schema.String,
}) {}
