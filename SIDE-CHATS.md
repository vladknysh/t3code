# Side chat status for T3 Code

See from the sidebar what a thread's side chats are doing, as a custom frontend for the official T3 Code desktop app. No server changes.

- **One icon per status** on the thread's sidebar row: needs you, failed, done or working. A number shows only when several side chats share a status.
- **Colors come from your theme**: its warning, error, success and info colors.
- **Closed groups** and the closed **Working** section show the same icons on their header, so a hidden thread's side chats stay visible.
- **Click an icon** to open a side chat with that status. Reading a finished or failed one clears it.

The icons sit with the running subagents count, so hiding **Running subagents** in the sidebar row layout hides them too.

## Use it

This branch is built on T3 Code `v0.1.18-nightly.20261222.6614`. Match it to the version in **About T3 Code**.

```sh
git clone -b side-chats-custom-frontend https://github.com/vladknysh/t3code.git
cd t3code
vp i
cd apps/web
vp build
```

In the desktop app, open **View → Use Custom Frontend…**, choose the `apps/web/dist` folder, then **Trust and Use**. **View → Restore Bundled Frontend** switches back.

Custom frontends run with your desktop permissions; read [the guide](docs/user/custom-frontends.md) first.
