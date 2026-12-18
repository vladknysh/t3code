#!/usr/bin/env node
// Fork release gate for vladknysh/t3code. Nothing reaches a machine until a build is approved.
//
//   status [--json]        what each ref points at, and whether an approved build waits to install
//   verify [--upstream]    build fork/main (or fork/main + origin/main) and run the checks
//   approve <sha> [--override <reason>]   move fork `approved` to a verified sha
//   sync                   install the approved build on every remote machine, then this one
//
// State lives in git (fork `main`, fork `approved`) and in ~/.t3/fork on each machine.
// See scripts/fork/README.md for the whole flow.
import * as ChildProcess from "node:child_process";
import * as FS from "node:fs";
import * as Path from "node:path";

import {
  FORK_HOME as HOME,
  FORK_URL,
  forkFile as file,
  isAlive,
  readConfig as config,
  readJson,
  readStatus,
  writeJson,
  type CheckResult,
  type ForkRun as Run,
  type VerifyRecord,
} from "../../apps/server/src/fork/forkGate.ts";

const APP_NAME = "T3 Code (Nightly).app";

const sh = (cmd: string, args: ReadonlyArray<string>, cwd?: string) =>
  ChildProcess.execFileSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

/** Runs a shell step with output appended to the run log. Returns ok and the last lines. */
function step(log: string, name: string, run: string, cwd: string): CheckResult {
  updateRun({ step: name });
  FS.appendFileSync(log, `\n=== ${name}: ${run}\n`);
  const started = Date.now();
  const fd = FS.openSync(log, "a");
  const result = ChildProcess.spawnSync("zsh", ["-c", run], {
    cwd,
    stdio: ["ignore", fd, fd],
    env: {
      ...process.env,
      ASDF_RUST_VERSION: process.env.ASDF_RUST_VERSION ?? "1.95.0",
      // The lockfile is upstream's, already installed by its CI: hold it to pnpm's default
      // one-day release age, not a stricter personal default. `pnpm run` re-checks it too.
      pnpm_config_minimum_release_age: "1440",
    },
  });
  FS.closeSync(fd);
  const seconds = Math.round((Date.now() - started) / 1000);
  const ok = result.status === 0;
  const tail = ok ? undefined : FS.readFileSync(log, "utf8").split("\n").slice(-25).join("\n");
  FS.appendFileSync(
    log,
    `=== ${name}: ${ok ? "ok" : `failed (${result.status})`} in ${seconds}s\n`,
  );
  return { name, ok, seconds, ...(tail ? { tail } : {}) };
}

function beginRun(kind: Run["kind"]): { run: Run; log: string } {
  const current = readJson<Run>(file("run.json"));
  if (current && !current.finishedAt && isAlive(current.pid)) {
    throw new Error(
      `A ${current.kind} run is already going (pid ${current.pid}, step: ${current.step}).`,
    );
  }
  const id = `${new Date().toISOString().replaceAll(/[:.]/g, "-")}-${kind}`;
  const run: Run = {
    id,
    kind,
    pid: process.pid,
    step: "starting",
    startedAt: new Date().toISOString(),
  };
  writeJson(file("run.json"), run);
  const log = file("runs", `${id}.log`);
  FS.mkdirSync(Path.dirname(log), { recursive: true });
  return { run, log };
}
function updateRun(patch: Partial<Run>) {
  const run = readJson<Run>(file("run.json"));
  if (run && run.pid === process.pid) writeJson(file("run.json"), { ...run, ...patch });
}

/** Branch head on the fork without a checkout. */
function lsRemote(url: string, ref: string): string | null {
  try {
    return sh("git", ["ls-remote", url, `refs/heads/${ref}`]).split(/\s+/)[0] || null;
  } catch {
    return null;
  }
}

/** Version that sorts like a nightly: upstream base, commit date, and fork commit count. */
function forkVersion(src: string): string {
  const base = JSON.parse(FS.readFileSync(Path.join(src, "apps/desktop/package.json"), "utf8"))
    .version as string;
  const [major, minor, patch] = base.split(".").map(Number);
  const date = sh("git", ["log", "-1", "--format=%cd", "--date=format:%Y%m%d"], src);
  const count = sh("git", ["rev-list", "--count", "HEAD"], src);
  return `${major}.${minor}.${(patch ?? 0) + 1}-nightly.${date}.${count}`;
}
export const buildDir = (sha: string) => file("builds", sha.slice(0, 12));
const appIn = (sha: string) => Path.join(buildDir(sha), "mac-arm64", APP_NAME);

function copyMigrateCheck(src: string): true {
  FS.copyFileSync(
    Path.join(import.meta.dirname, "../../apps/server/scripts/fork-migrate-check.ts"),
    Path.join(src, "apps/server/scripts/fork-migrate-check.ts"),
  );
  return true;
}

function verify(mergeUpstream: boolean) {
  const cfg = config();
  if (!cfg.repo)
    throw new Error("This machine has no `repo` in ~/.t3/fork/config.json, so it can't build.");
  const { log } = beginRun("verify");
  const src = file("src");
  const finish = (outcome: "ok" | "failed", reason?: string) =>
    updateRun({ finishedAt: new Date().toISOString(), outcome, ...(reason ? { reason } : {}) });
  try {
    sh("git", ["fetch", "-q", "origin", "main"], cfg.repo);
    sh("git", ["fetch", "-q", "fork", "main"], cfg.repo);
    if (!FS.existsSync(src)) sh("git", ["worktree", "add", "--detach", src, "fork/main"], cfg.repo);
    sh("git", ["config", "rerere.enabled", "true"], cfg.repo);
    sh("git", ["reset", "-q", "--hard"], src);
    sh("git", ["clean", "-fdq", "-e", "node_modules"], src);
    sh("git", ["checkout", "-q", "--detach", "fork/main"], src);
    const upstreamSha = sh("git", ["rev-parse", "origin/main"], src);
    if (mergeUpstream) {
      updateRun({ step: "Merge upstream" });
      try {
        sh(
          "git",
          ["merge", "-q", "--no-edit", "-m", "Merge upstream main into fork", "origin/main"],
          src,
        );
      } catch {
        // rerere may have resolved everything; a commit then succeeds.
        try {
          sh("git", ["commit", "-q", "--no-edit"], src);
        } catch {
          sh("git", ["merge", "--abort"], src);
          throw new Error(
            "Upstream merge conflicts that rerere has not seen. Resolve them in a PR.",
          );
        }
      }
    }
    const sha = sh("git", ["rev-parse", "HEAD"], src);
    const version = forkVersion(src);
    const checks: CheckResult[] = [];
    const run = (name: string, cmd: string) => {
      const result = step(log, name, cmd, src);
      checks.push(result);
      return result.ok;
    };
    const record = (ok: boolean): VerifyRecord => ({
      sha,
      version,
      upstreamSha,
      mergedUpstream: mergeUpstream,
      checks,
      ok,
      at: new Date().toISOString(),
    });
    const passed =
      run("Install", "pnpm install --frozen-lockfile") &&
      cfg.checks.every((check) => run(check.name, check.run)) &&
      run(
        "Desktop app builds",
        `set -a; source .env.example; set +a; rm -rf '${buildDir(sha)}'; node scripts/build-desktop-artifact.ts --platform mac --target dir --arch arm64 --build-version ${version} --output-dir '${buildDir(sha)}'`,
      ) &&
      // The gate's own migration check, run against the candidate's migrations. Copied in after
      // lint so an untracked file can't fail the candidate's checks.
      copyMigrateCheck(src) &&
      run(
        "Migrates a copy of the real database",
        // VACUUM INTO reads one consistent snapshot of the live database without writing to it.
        `tmp=$(mktemp -d) && sqlite3 -readonly "$HOME/.t3/userdata/statev2.sqlite" "VACUUM INTO '$tmp/statev2.sqlite'" && node apps/server/scripts/fork-migrate-check.ts --db "$tmp/statev2.sqlite"; code=$?; rm -rf "$tmp"; exit $code`,
      );
    writeJson(file("verify", `${sha}.json`), record(passed));
    console.log(JSON.stringify(record(passed), null, 2));
    finish(passed ? "ok" : "failed", passed ? undefined : checks.find((c) => !c.ok)?.name);
    if (!passed) process.exitCode = 1;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    FS.appendFileSync(log, `\n${reason}\n`);
    finish("failed", reason);
    throw error;
  }
}

function approve(sha: string, override: string | undefined) {
  const cfg = config();
  if (!cfg.repo) throw new Error("Approve from the builder machine.");
  const record = readJson<VerifyRecord>(file("verify", `${sha}.json`));
  if (!record) throw new Error(`No verify record for ${sha}. Run verify first.`);
  if (!record.ok && !override) {
    const failed = record.checks.filter((c) => !c.ok).map((c) => c.name);
    throw new Error(
      `${sha.slice(0, 12)} failed: ${failed.join(", ")}. Pass --override "<reason>" to approve anyway.`,
    );
  }
  const src = file("src");
  // Plain pushes, never forced: main and approved only move forward.
  sh("git", ["push", "-q", "fork", `${sha}:refs/heads/main`], src);
  sh("git", ["push", "-q", "fork", `${sha}:refs/heads/approved`], src);
  writeJson(file("verify", `${sha}.json`), {
    ...record,
    approval: { at: new Date().toISOString(), ...(override ? { override } : {}) },
  });
  console.log(`Approved ${sha.slice(0, 12)} (${record.version}).`);
}

function sync() {
  const cfg = config();
  const approved = lsRemote(FORK_URL, "approved");
  if (!approved) throw new Error("Nothing is approved yet.");
  const record = readJson<VerifyRecord>(file("verify", `${approved}.json`));
  if (!record || !FS.existsSync(appIn(approved))) {
    throw new Error(
      `No local build of approved ${approved.slice(0, 12)}. Sync from the machine that verified it.`,
    );
  }
  const { log } = beginRun("sync");
  const installer = Path.join(import.meta.dirname, "install-app.sh");
  const finish = (outcome: "ok" | "failed", reason?: string) =>
    updateRun({ finishedAt: new Date().toISOString(), outcome, ...(reason ? { reason } : {}) });
  // Remote machines first: this machine hosts the caller and goes down when it installs.
  for (const remote of cfg.remotes) {
    const dest = `.t3/fork/builds/${approved.slice(0, 12)}/`;
    const ok =
      step(
        log,
        `${remote.name}: copy`,
        `ssh ${remote.ssh} mkdir -p ${dest} && rsync -a --delete '${buildDir(approved)}/' ${remote.ssh}:${dest} && rsync -a '${installer}' ${remote.ssh}:.t3/fork/install-app.sh`,
        HOME,
      ).ok &&
      // Single quotes: the remote shell expands $HOME and keeps the app path (spaces) in one word.
      step(
        log,
        `${remote.name}: install`,
        `ssh ${remote.ssh} 'bash .t3/fork/install-app.sh "$HOME/${dest}mac-arm64/${APP_NAME}" ${record.version} ${approved}'`,
        HOME,
      ).ok;
    if (!ok) {
      finish(
        "failed",
        `${remote.name} did not install; it keeps its previous build. This machine was not touched.`,
      );
      process.exitCode = 1;
      return;
    }
  }
  updateRun({ step: "this machine: install" });
  finish("ok");
  // Detached in tmux so it outlives this app when it quits it.
  sh("tmux", [
    "new-session",
    "-d",
    "-s",
    "t3fork-install",
    `bash '${installer}' '${appIn(approved)}' ${record.version} ${approved} >> '${log}' 2>&1`,
  ]);
  console.log(
    `Remotes done. This machine installs ${record.version} in tmux t3fork-install; log: ${log}`,
  );
}

const [command, ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const index = rest.indexOf(`--${name}`);
  return index === -1 ? undefined : (rest[index + 1] ?? "");
};
try {
  switch (command) {
    case "status": {
      const value = await readStatus();
      console.log(rest.includes("--json") ? JSON.stringify(value) : JSON.stringify(value, null, 2));
      break;
    }
    case "verify":
      verify(rest.includes("--upstream"));
      break;
    case "approve":
      if (!rest[0]) throw new Error("Usage: approve <sha> [--override <reason>]");
      approve(rest[0], flag("override"));
      break;
    case "sync":
      sync();
      break;
    default:
      console.log("Usage: node scripts/fork/fork.ts status|verify [--upstream]|approve <sha>|sync");
      process.exitCode = command ? 1 : 0;
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
