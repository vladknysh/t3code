import { ForkGateReleaseResult, ForkGateStatus, OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as ForkGate from "../../../fork/ForkGate.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    ForkGate.ForkGate,
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
};

export const ForkToolkit = Toolkit.make(
  Tool.make("t3_fork_status", {
    ...shared,
    description:
      "Fork release gate: builds installed here, approved, fork `main`, newest official nightly, latest verify checks, current run. `state` is what the update button shows; `off` means no gate here.",
    success: ForkGateStatus,
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false),
  Tool.make("t3_fork_release", {
    ...shared,
    description:
      "`verify`: build fork main (`upstream: true` merges the newest nightly first) and run checks, desktop build and a real-DB migration copy; takes minutes, poll t3_fork_status. `approve`: allow machines to install a verified `sha`; `override` with a reason only for an unrelated failure. `sync`: install the approved build on every machine; ask Vlad first.",
    // An MCP tool's input must be one object, so the actions share one flat shape.
    parameters: Schema.Struct({
      action: Schema.Literals(["verify", "approve", "sync"]),
      upstream: Schema.optionalKey(Schema.Boolean),
      sha: Schema.optionalKey(Schema.String),
      override: Schema.optionalKey(Schema.String),
    }),
    success: ForkGateReleaseResult,
  }).annotate(Tool.Destructive, true),
);
