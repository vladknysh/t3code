// oxlint-disable effecttsgo/node-builtin-import -- fork-only tooling, shared with scripts/fork/fork.ts.
/**
 * Fork release gate (vladknysh/t3code only). A build reaches a machine only after it is verified
 * and approved. Truth lives in two places:
 * - git: fork `main` (what is merged) and fork `approved` (what may be installed);
 * - ~/.t3/fork on each machine: config, verify records, the installed build, the current run.
 *
 * The server reads status here directly and starts long runs through scripts/fork/fork.ts in
 * tmux, because a sync quits this very app.
 */
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

export const FORK_HOME = Path.join(OS.homedir(), ".t3", "fork");
export const FORK_URL = "https://github.com/vladknysh/t3code.git";
export const UPSTREAM_URL = "https://github.com/pingdotgg/t3code.git";

export interface ForkConfig {
  /** A checkout of the fork with remotes `origin` (upstream) and `fork`. Only the builder has one. */
  readonly repo: string | null;
  readonly remotes: ReadonlyArray<{ readonly name: string; readonly ssh: string }>;
  /** Shell commands every candidate must pass, run in the build worktree. */
  readonly checks: ReadonlyArray<{ readonly name: string; readonly run: string }>;
}
export interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  readonly seconds: number;
  readonly tail?: string;
}
export interface VerifyRecord {
  readonly sha: string;
  readonly version: string;
  /** The official nightly this build contains, when verify merged one. */
  readonly upstream: Nightly | null;
  readonly checks: ReadonlyArray<CheckResult>;
  readonly ok: boolean;
  readonly at: string;
  readonly approval?: { readonly at: string; readonly override?: string };
}
export interface Installed {
  readonly sha: string;
  readonly version: string;
  readonly at: string;
}
export interface ForkRun {
  readonly id: string;
  readonly kind: "verify" | "sync";
  readonly pid: number;
  readonly step: string;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly outcome?: "ok" | "failed";
  readonly reason?: string;
}
/** What the update button shows. The first that applies wins. */
export type GateState =
  | "syncing"
  | "verifying"
  | "update-ready"
  | "blocked"
  | "awaiting-approval"
  | "up-to-date";
export interface GateStatus {
  readonly state: GateState;
  readonly canBuild: boolean;
  readonly installed: Installed | null;
  readonly approved: string | null;
  readonly main: string | null;
  /** Newest official nightly. A newer one than the approved build contains needs a verify. */
  readonly upstream: Nightly | null;
  /** Newest verify record on this machine, passed or not. */
  readonly latestVerify: VerifyRecord | null;
  readonly run: ForkRun | null;
}

const DEFAULT_CONFIG: ForkConfig = {
  repo: null,
  remotes: [],
  checks: [
    { name: "Lint and typecheck", run: "pnpm run check" },
    { name: "Tests", run: "pnpm run test" },
  ],
};

export const forkFile = (...parts: ReadonlyArray<string>) => Path.join(FORK_HOME, ...parts);

export function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(FS.readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

export function writeJson(path: string, value: unknown): void {
  FS.mkdirSync(Path.dirname(path), { recursive: true });
  FS.writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

export const readConfig = (): ForkConfig => ({
  ...DEFAULT_CONFIG,
  ...readJson<Partial<ForkConfig>>(forkFile("config.json")),
});

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Reads a branch head without a checkout, so machines that don't build can read status too. */
function lsRemote(url: string, branch: string): Promise<string | null> {
  return new Promise((resolve) => {
    ChildProcess.execFile(
      "git",
      ["ls-remote", url, `refs/heads/${branch}`],
      { encoding: "utf8", timeout: 15_000 },
      (error, stdout) => resolve(error ? null : stdout.split(/\s+/)[0] || null),
    );
  });
}

export interface Nightly {
  readonly tag: string;
  readonly sha: string;
}

/** The newest official nightly tag upstream, e.g. v0.1.17-nightly.20261218.6431. */
export function latestNightly(): Promise<Nightly | null> {
  return new Promise((resolve) => {
    ChildProcess.execFile(
      "git",
      ["ls-remote", "--tags", UPSTREAM_URL, "refs/tags/v*-nightly.*"],
      { encoding: "utf8", timeout: 15_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout) => {
        if (error) return resolve(null);
        const shas = new Map<string, string>();
        for (const line of stdout.split("\n")) {
          const [sha, ref] = line.split("\t");
          if (!sha || !ref) continue;
          // Annotated tags list the tag object, then the commit as `^{}`; keep the commit.
          const tag = ref.replace("refs/tags/", "").replace("^{}", "");
          if (ref.endsWith("^{}") || !shas.has(tag)) shas.set(tag, sha);
        }
        const order = (tag: string) => {
          const match = /-nightly\.(\d{8})\.(\d+)$/.exec(tag);
          return match ? Number(match[1]) * 1e6 + Number(match[2]) : -1;
        };
        const newest = [...shas.keys()].toSorted((a, b) => order(b) - order(a))[0];
        resolve(newest ? { tag: newest, sha: shas.get(newest) ?? "" } : null);
      },
    );
  });
}

function latestVerify(): VerifyRecord | null {
  const dir = forkFile("verify");
  if (!FS.existsSync(dir)) return null;
  return (
    FS.readdirSync(dir)
      .flatMap((name) => readJson<VerifyRecord>(Path.join(dir, name)) ?? [])
      .toSorted((a, b) => b.at.localeCompare(a.at))[0] ?? null
  );
}

/** Whether the newest verify already covers this nightly (merged it, or a later one). */
function containsNightly(verify: VerifyRecord | null, nightly: Nightly): boolean {
  return verify?.upstream?.tag !== undefined && verify.upstream.tag >= nightly.tag;
}

export function activeRun(): ForkRun | null {
  const run = readJson<ForkRun>(forkFile("run.json"));
  return run && !run.finishedAt && isAlive(run.pid) ? run : null;
}

export async function readStatus(): Promise<GateStatus> {
  const run = readJson<ForkRun>(forkFile("run.json"));
  const active = activeRun();
  const installed = readJson<Installed>(forkFile("installed.json"));
  const [approved, main, upstream] = await Promise.all([
    lsRemote(FORK_URL, "approved"),
    lsRemote(FORK_URL, "main"),
    latestNightly(),
  ]);
  const verify = latestVerify();
  const state: GateState =
    active?.kind === "sync"
      ? "syncing"
      : active?.kind === "verify"
        ? "verifying"
        : approved !== null && approved !== installed?.sha
          ? "update-ready"
          : verify !== null && !verify.ok && verify.sha !== approved
            ? "blocked"
            : main !== approved || (upstream !== null && !containsNightly(verify, upstream))
              ? "awaiting-approval"
              : "up-to-date";
  return {
    state,
    canBuild: readConfig().repo !== null,
    installed,
    approved,
    main,
    upstream,
    latestVerify: verify,
    run,
  };
}

/** The CLI in the builder's checkout. Only the builder (config `repo`) runs gate commands. */
function cliPath(): string {
  const { repo } = readConfig();
  if (repo === null) {
    throw new Error(
      "This machine doesn't build fork releases (no `repo` in ~/.t3/fork/config.json).",
    );
  }
  return Path.join(repo, "scripts/fork/fork.ts");
}

/**
 * Starts verify or sync in a detached tmux session and returns at once: verify runs for many
 * minutes, and sync quits this app.
 */
export function startRun(kind: ForkRun["kind"], options: { readonly upstream?: boolean } = {}) {
  const cli = cliPath();
  const running = activeRun();
  if (running) throw new Error(`A ${running.kind} run is already going: ${running.step}.`);
  const session = `t3fork-${kind}`;
  const out = forkFile("runs", `${session}.out`);
  FS.mkdirSync(Path.dirname(out), { recursive: true });
  const flags = kind === "verify" && options.upstream ? " --upstream" : "";
  ChildProcess.execFileSync("tmux", [
    "new-session",
    "-d",
    "-s",
    session,
    `node '${cli}' ${kind}${flags} > '${out}' 2>&1`,
  ]);
  return { session };
}

/** Moves fork `approved` to a verified sha. Fast, so it runs inline and reports the CLI's answer. */
export function approve(sha: string, override?: string): string {
  const result = ChildProcess.spawnSync(
    "node",
    [cliPath(), "approve", sha, ...(override ? ["--override", override] : [])],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (result.status !== 0) throw new Error((result.stderr || result.stdout).trim());
  return result.stdout.trim();
}
