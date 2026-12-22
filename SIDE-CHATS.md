# Side chat status for T3 Code

See from the sidebar what a thread's side chats are doing, as a custom frontend for the official T3 Code desktop app. No server changes.

- **A small icon and a count** appear on the thread's sidebar row while a side chat has something to show: blue is working, green is done and unread, red is failed, indigo needs you.
- **The most urgent status wins** when a thread has several side chats. Hover the icon to see all of them.
- **Closed groups** and the closed **Working** section show the same icon on their header, so a hidden thread's side chats stay visible.
- **Click the icon** to open that side chat. Reading a finished or failed one clears it.

The icon sits with the running subagents count, so hiding **Running subagents** in the sidebar row layout hides it too.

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
