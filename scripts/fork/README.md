# Fork release gate

Vlad's fork (`vladknysh/t3code`) runs on his MacBook and Mac mini instead of the official nightly. No machine updates until an agent has checked a fork build against the newest official nightly and approved it.

## Flow

1. **Verify** (`fork.sh verify --upstream`, or the shield button, the command palette, or MCP `t3_fork_release { action: "verify", upstream: true }`). In a clean worktree at `~/.t3/fork/src`, it takes fork `main` and merges the newest official nightly tag. Then it runs:
   - install
   - the checks in `config.json` (default: `pnpm run check`, `pnpm run test`)
   - the desktop app build
   - the candidate's migrations, on a read-only `VACUUM INTO` copy of this machine's database

   The result goes to `~/.t3/fork/verify/<sha>.json`.

2. **Approve** (`fork.sh approve <sha>`, or MCP `action: "approve"`). This pushes the sha to fork `main` and fork `approved`, without force. A failed record needs `--override <reason>`.
3. **Sync** (`fork.sh sync`, or the shield's "Install on all machines"). The approved build goes to each machine in `remotes` first: rsync, then `install-app.sh`. This machine installs last, in tmux `t3fork:install`, because installing quits the app.

`install-app.sh` quits T3 Code and takes an APFS clone snapshot of `statev2.sqlite`. It keeps the old app in `~/.t3/fork/prev` and puts in the new one. If the server doesn't report the new version within 120 s, it puts back both the app and the database.

## Setup on a machine

`~/.t3/fork/config.json`:

```json
{
  "repo": "/Users/vladmini/workspace/ccsandbox/t3-ideas/t3code",
  "remotes": [{ "name": "mbp", "ssh": "mbp" }]
}
```

- **The builder** has `repo`: a checkout with remotes `origin` (upstream) and `fork`.
- **Other machines** only need an empty `{}`. Their button shows the state, and they install what the builder sends.
- **No config file:** the stock update button shows instead.

Building needs Rust 1.95 or later (`asdf install rust 1.95.0`; the script sets `ASDF_RUST_VERSION`).

## Demo

Start a server with `T3CODE_FORK_GATE_DEMO` set to `verifying`, `update-ready`, `blocked`, `awaiting-approval` or `up-to-date`. The shield shows that state with fixture checks, and every release action answers "did not run".

## Decisions

- **Gate on the newest official nightly tag, not upstream `main`.** `main` moves many times an hour. A nightly is a build Ping already shipped, so one gate run per day is enough.
- **Build once and ship the `.app`.** Both Macs are arm64, so one build runs on both and they get the same bytes. The alternative, building on each machine, doubles the build time and lets each machine's `node_modules` drift apart.
- **Approval is a git branch (`approved`).** Every machine can read it with `git ls-remote`, it moves only forward, and its history is the audit log. The alternative was a file on one machine, which the other machine can't see.
- **T3's own updater can't carry the fork.** On macOS, Squirrel installs an update only when it is signed with the same identity as the running app, and fork builds are signed ad hoc. That is inferred, not tried. Fork builds also ship without `app-update.yml`, so the nightly updater can't put a machine back on upstream.
- **The gate CLI is a bash script.** It mostly runs other commands (git, pnpm, rsync, ssh) and writes small JSON files with `jq`. The server and the UI read those files through the Effect `ForkGate` service.
