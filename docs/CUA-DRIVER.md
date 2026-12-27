# Computer control in Jelly

**Settings → Computer control** enables `cua_driver` for all agents on new runs.
It is off by default. Enabling Cua does not replace shell, file, CAD or attachment
tools. Connected Chrome is still the browser tool. **Chrome viewer** is a separate
human-only feature, not a prerequisite for Cua.

## Linux

Jelly uses its own persistent X11 desktop, not the screen of the person signed in.
It runs Xvfb at 1920 × 1080 with Openbox, a separate D-Bus session and AT-SPI.
It does not depend on GNOME, Wayland, a shell extension or a graphical login.
The X server requires a private authorization cookie and does not listen on TCP.
This is a separate display, **not a sandbox**: applications run as the Jelly user.

1. Use Linux with systemd user services (249 or newer). Install the dependencies.
   On Ubuntu, for example:

   ```sh
   sudo apt install xvfb openbox xauth x11-utils x11-xserver-utils dbus at-spi2-core libxi6 util-linux
   ```

2. Install [Cua Driver](https://cua.ai/docs/cua-driver/quickstart) as that user.
   Jelly uses its CLI; it does not need MCP registration or a global daemon.

   ```sh
   curl -fsSL https://cua.ai/driver/install.sh | bash -s -- --no-connect --no-test
   ```

3. Turn on **Computer control** and click **Test connection**. On first use Jelly
   installs its user services from `scripts/cua/` and starts them. For unattended
   boot, enable lingering for the Jelly user (`loginctl enable-linger "$USER"`).
   To refresh the installed scripts after an upgrade, run `bun run cua:setup` and
   restart `jelly-cua-desktop.service` when applications are idle.

Use `launch_app` to open an application. From a shell, launch GUI programs with
`~/.local/bin/jelly-desktop APP` to use the same display and accessibility bus.
For a simple test, ask an agent to launch GNOME Calculator, click **6 × 7 =** and
read **42** from a new window snapshot. A `cua_driver` call takes `tool` and `args`;
`describe: true` shows the schema without acting. Jelly owns the session label.

## Recovery and operation

The user services `jelly-cua-desktop.service` and `jelly-cua-driver.service` restart
after failures. Before sending a command Jelly checks the dedicated daemon and
starts it if needed. It never replays input or falls back to the logged-in display.
A restarted application may lose unsaved work. Re-read the window before acting.

```sh
systemctl --user status jelly-cua-desktop jelly-cua-driver
~/.local/bin/jelly-desktop ~/.local/bin/cua-driver doctor
```

Disabling the switch revokes new tool calls; it cannot undo dispatched actions.
To shut down the dedicated desktop as well, disable the switch first, then run
`systemctl --user disable --now jelly-cua-desktop.service`. This closes its apps.

## macOS

Cua uses the local Mac desktop. Follow the [driver setup guide](https://cua.ai/docs/cua-driver/quickstart),
grant Accessibility and Screen Recording, and configure [daemon startup](https://cua.ai/docs/cua-driver/guides/operate).
Then enable **Settings → Computer control**. No Linux services are installed.

## Privacy

Screenshots and visible text can enter model context and history. Active viewer
reservations and private sign-ins block native agent actions. Jelly retries safe
teardown of interrupted viewers in the background. It never acknowledges an
unfinished sign-in, reopens a viewer or deletes uncertain cleanup evidence to
restore access. A verified dead virtual display from a prior boot does not reserve
the new desktop. These controls do not restrict agents with independent shell access.
