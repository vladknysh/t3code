# Pinned messages for T3 Code

Telegram-style pins for agent replies, as a custom frontend for the official T3 Code desktop app. No server changes.

- **Pin any agent reply** from its action row.
- **A bar at the top of the thread** shows the newest pin. Click it to jump to the reply; click again to walk to the older pins. The list button shows every pin.
- **A pin button with the count** sits in the thread header. Click it to hide the bar, click again to show it. The choice is kept per device.
- **The minimap marks pins.** Lines whose reply is pinned take your theme's accent colour, and hovering one names the pin.
- **Pins sync** across your devices and survive reloads. They are stored as thread tags the official server already keeps.

## Use it

This branch is built on T3 Code `v0.1.18-nightly.20261222.6614`. Match it to the version in **About T3 Code**.

```sh
git clone -b pins-custom-frontend https://github.com/vladknysh/t3code.git
cd t3code
vp i
cd apps/web
vp build
```

In the desktop app, open **View → Use Custom Frontend…**, choose the `apps/web/dist` folder, then **Trust and Use**. **View → Restore Bundled Frontend** switches back.

Custom frontends run with your desktop permissions; read [the guide](docs/user/custom-frontends.md) first.
