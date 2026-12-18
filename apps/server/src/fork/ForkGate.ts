/**
 * Fork release gate (Vlad's fork only). A build reaches a machine only after an agent verified it
 * against the newest official nightly and approved it. Git holds the decision (fork branches
 * `main` and `approved`); `<baseDir>/fork` holds this machine's config, records and current run.
 * Long work runs in scripts/fork/fork.sh under tmux, because sync quits this very app.
 */
import {
  ForkGateError,
  ForkGateVerifyRecord,
  type ForkGateReleaseInput,
  type ForkGateState,
  type ForkGateStatus,
} from "@t3tools/contracts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { demoStatus, DemoState } from "./forkGateDemo.ts";

const FORK_URL = "https://github.com/vladknysh/t3code.git";
const UPSTREAM_URL = "https://github.com/pingdotgg/t3code.git";

const ForkConfigFile = Schema.fromJsonString(
  Schema.Struct({ repo: Schema.optionalKey(Schema.NullOr(Schema.String)) }),
);
const InstalledFile = Schema.fromJsonString(
  Schema.Struct({ sha: Schema.String, version: Schema.String }),
);
const RunFile = Schema.fromJsonString(
  Schema.Struct({
    kind: Schema.Literals(["verify", "sync"]),
    pid: Schema.Number,
    step: Schema.String,
    startedAt: Schema.String,
    finishedAt: Schema.optionalKey(Schema.String),
    outcome: Schema.optionalKey(Schema.Literals(["ok", "failed"])),
    reason: Schema.optionalKey(Schema.String),
  }),
);
const VerifyFile = Schema.fromJsonString(ForkGateVerifyRecord);

/** Orders nightly tags like v0.1.17-nightly.20261218.6431 by date, then build number. */
function nightlyOrder(tag: string): number {
  const match = /-nightly\.(\d{8})\.(\d+)$/.exec(tag);
  return match ? Number(match[1]) * 1e6 + Number(match[2]) : -1;
}

/** Newest official nightly in `git ls-remote --tags` output, as its commit (peeled) sha. */
export function newestNightly(lsRemoteTags: string): { tag: string; sha: string } | null {
  const shas = new Map<string, string>();
  for (const line of lsRemoteTags.split("\n")) {
    const [sha, ref] = line.split("\t");
    if (!sha || !ref) continue;
    const tag = ref.replace("refs/tags/", "").replace("^{}", "");
    // Annotated tags list the tag object, then its commit as `^{}`; keep the commit.
    if (ref.endsWith("^{}") || !shas.has(tag)) shas.set(tag, sha);
  }
  const tag = [...shas.keys()].toSorted((a, b) => nightlyOrder(b) - nightlyOrder(a))[0];
  return tag === undefined ? null : { tag, sha: shas.get(tag) ?? "" };
}

/** What the update button shows. The first that applies wins. */
export function gateState(input: {
  readonly activeRun: "verify" | "sync" | null;
  readonly approved: string | null;
  readonly installed: string | null;
  readonly main: string | null;
  readonly latestVerify: ForkGateVerifyRecord | null;
  readonly upstreamTag: string | null;
}): Exclude<ForkGateState, "off"> {
  const { activeRun, approved, installed, main, latestVerify, upstreamTag } = input;
  if (activeRun === "sync") return "syncing";
  if (activeRun === "verify") return "verifying";
  if (approved !== null && approved !== installed) return "update-ready";
  if (latestVerify !== null && !latestVerify.ok && latestVerify.sha !== approved) return "blocked";
  const coversNightly =
    upstreamTag === null ||
    nightlyOrder(latestVerify?.upstream?.tag ?? "") >= nightlyOrder(upstreamTag);
  const passedUnapproved =
    latestVerify !== null && latestVerify.ok && latestVerify.sha !== approved;
  return main !== approved || passedUnapproved || !coversNightly
    ? "awaiting-approval"
    : "up-to-date";
}

export class ForkGate extends Context.Service<
  ForkGate,
  {
    readonly status: Effect.Effect<ForkGateStatus>;
    readonly release: (input: ForkGateReleaseInput) => Effect.Effect<string, ForkGateError>;
  }
>()("t3/fork/ForkGate") {}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const { baseDir } = yield* ServerConfig.ServerConfig;
  const demo = yield* Config.schema(DemoState, "T3CODE_FORK_GATE_DEMO").pipe(Config.option);
  const home = path.join(baseDir, "fork");

  const readFile = <A>(schema: Schema.Codec<A, string>, file: string) =>
    fs
      .readFileString(file)
      .pipe(
        Effect.flatMap(Schema.decodeEffect(schema)),
        Effect.option,
        Effect.map(Option.getOrNull),
      );

  const run = (command: string, args: ReadonlyArray<string>, cwd?: string) =>
    runner.run({ command, args, cwd, timeout: "20 seconds" }).pipe(
      Effect.mapError((error) => new ForkGateError({ message: error.message })),
      Effect.flatMap((out) =>
        out.code === 0
          ? Effect.succeed(out.stdout.trim())
          : Effect.fail(new ForkGateError({ message: (out.stderr || out.stdout).trim() })),
      ),
    );

  const headOf = (url: string, branch: string) =>
    run("git", ["ls-remote", url, `refs/heads/${branch}`]).pipe(
      Effect.map((out) => out.split(/\s+/)[0] || null),
      Effect.orElseSucceed(() => null),
    );

  // Three network round trips: shared by every caller for a minute.
  const remoteHeads = yield* Effect.cachedWithTTL(
    Effect.all(
      {
        approved: headOf(FORK_URL, "approved"),
        main: headOf(FORK_URL, "main"),
        upstream: run("git", ["ls-remote", "--tags", UPSTREAM_URL, "refs/tags/v*-nightly.*"]).pipe(
          Effect.map(newestNightly),
          Effect.orElseSucceed(() => null),
        ),
      },
      { concurrency: "unbounded" },
    ),
    Duration.minutes(1),
  );

  const repo = readFile(ForkConfigFile, path.join(home, "config.json")).pipe(
    Effect.map((config) => config?.repo ?? null),
  );

  const isAlive = (pid: number) =>
    run("kill", ["-0", String(pid)]).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  const latestVerify = fs.readDirectory(path.join(home, "verify")).pipe(
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
    Effect.flatMap((names) =>
      Effect.forEach(names, (name) => readFile(VerifyFile, path.join(home, "verify", name))),
    ),
    Effect.map(
      (records) =>
        records
          .filter((record) => record !== null)
          .toSorted((a, b) => b.at.localeCompare(a.at))[0] ?? null,
    ),
  );

  const status: Effect.Effect<ForkGateStatus> = Effect.gen(function* () {
    if (Option.isSome(demo)) return demoStatus(demo.value);
    const configured = yield* fs
      .exists(path.join(home, "config.json"))
      .pipe(Effect.orElseSucceed(() => false));
    const off: ForkGateStatus = {
      state: "off",
      canBuild: false,
      demo: false,
      installed: null,
      approved: null,
      main: null,
      upstream: null,
      latestVerify: null,
      run: null,
    };
    if (!configured) return off;
    const runFile = yield* readFile(RunFile, path.join(home, "run.json"));
    const active =
      runFile !== null && runFile.finishedAt === undefined && (yield* isAlive(runFile.pid))
        ? runFile.kind
        : null;
    const installed = yield* readFile(InstalledFile, path.join(home, "installed.json"));
    const verify = yield* latestVerify;
    const heads = yield* remoteHeads;
    return {
      state: gateState({
        activeRun: active,
        approved: heads.approved,
        installed: installed?.sha ?? null,
        main: heads.main,
        latestVerify: verify,
        upstreamTag: heads.upstream?.tag ?? null,
      }),
      canBuild: (yield* repo) !== null,
      demo: false,
      installed,
      approved: heads.approved,
      main: heads.main,
      upstream: heads.upstream,
      latestVerify: verify,
      run: runFile === null ? null : Struct.omit(runFile, ["pid"]),
    };
  });

  const release = Effect.fn("ForkGate.release")(function* (input: ForkGateReleaseInput) {
    if (Option.isSome(demo)) {
      return `Demo mode (T3CODE_FORK_GATE_DEMO): ${input.action} did not run.`;
    }
    const checkout = yield* repo;
    if (checkout === null) {
      return yield* new ForkGateError({
        message: "This machine doesn't build fork releases: ~/.t3/fork/config.json has no `repo`.",
      });
    }
    const cli = path.join(checkout, "scripts/fork/fork.sh");
    if (input.action === "approve") {
      return yield* run("bash", [
        cli,
        "approve",
        input.sha,
        ...(input.override === undefined ? [] : ["--override", input.override]),
      ]);
    }
    const current = yield* status;
    if (current.state === "verifying" || current.state === "syncing") {
      return yield* new ForkGateError({ message: `A run is already going: ${current.run?.step}.` });
    }
    if (input.action === "sync" && current.state !== "update-ready") {
      return yield* new ForkGateError({
        message: "No approved build waits to be installed. Verify and approve one first.",
      });
    }
    const args = input.action === "verify" && input.upstream === true ? " --upstream" : "";
    const line = `bash '${cli}' ${input.action}${args}`;
    // One tmux session for the gate, one window per run, so `tmux ls` shows it as one project.
    yield* run("bash", [
      "-c",
      `tmux new-window -t =t3fork -n ${input.action} "${line}" 2>/dev/null || tmux new-session -d -s t3fork -n ${input.action} "${line}"`,
    ]);
    return input.action === "verify"
      ? "Verify started in tmux t3fork. Follow it with the fork status."
      : "Sync started in tmux t3fork. Other machines install first; this one restarts last.";
  });

  return ForkGate.of({ status, release });
});

export const layer = Layer.effect(ForkGate, make).pipe(Layer.provide(ProcessRunner.layer));
