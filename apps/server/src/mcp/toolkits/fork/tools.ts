import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

const Sha = Schema.NullOr(Schema.String);
const Check = Schema.Struct({
  name: Schema.String,
  ok: Schema.Boolean,
  seconds: Schema.Number,
  tail: Schema.optionalKey(Schema.String),
});

export const ForkStatus = Schema.Struct({
  state: Schema.Literals([
    "syncing",
    "verifying",
    "update-ready",
    "blocked",
    "awaiting-approval",
    "up-to-date",
  ]),
  canBuild: Schema.Boolean,
  installed: Schema.NullOr(Schema.Struct({ sha: Schema.String, version: Schema.String })),
  approved: Sha,
  main: Sha,
  upstream: Schema.NullOr(Schema.Struct({ tag: Schema.String, sha: Schema.String })),
  latestVerify: Schema.NullOr(
    Schema.Struct({
      sha: Schema.String,
      version: Schema.String,
      upstream: Schema.NullOr(Schema.Struct({ tag: Schema.String, sha: Schema.String })),
      ok: Schema.Boolean,
      at: Schema.String,
      checks: Schema.Array(Check),
      approval: Schema.optionalKey(
        Schema.Struct({ at: Schema.String, override: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
  run: Schema.NullOr(
    Schema.Struct({
      kind: Schema.Literals(["verify", "sync"]),
      step: Schema.String,
      startedAt: Schema.String,
      finishedAt: Schema.optionalKey(Schema.String),
      outcome: Schema.optionalKey(Schema.Literals(["ok", "failed"])),
      reason: Schema.optionalKey(Schema.String),
    }),
  ),
});

export const ForkToolkit = Toolkit.make(
  Tool.make("t3_fork_status", {
    ...shared,
    description:
      "Vlad's T3 fork release gate: what this machine runs (`installed`), what may be installed (`approved`), fork `main`, the newest official nightly, the newest verify record with each check, and the run in progress. `state` is what the update button shows.",
    parameters: Schema.Struct({}),
    success: ForkStatus,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_fork_release", {
    ...shared,
    description:
      "Move a fork build toward Vlad's machines. `verify` builds fork main (with `upstream: true`, fork main plus a merge of the newest official nightly) and runs lint, typecheck, tests, the desktop build and a migration of a copy of the real database; it runs for minutes, follow it with t3_fork_status. `approve` lets machines install a verified `sha`: first read its record and `git log <approved>..<sha>` for upstream changes that touch fork features; pass `override` with a reason only for a failure you confirmed is unrelated. `sync` installs the approved build on every machine and restarts T3 Code here last, ending this turn. Runs on the machine that builds.",
    parameters: Schema.Struct({
      action: Schema.Literals(["verify", "approve", "sync"]),
      upstream: Schema.optionalKey(Schema.Boolean),
      sha: Schema.optionalKey(Schema.String),
      override: Schema.optionalKey(Schema.String),
    }),
    success: Schema.Struct({ message: Schema.String }),
  }).annotate(Tool.Destructive, true),
);
