# Cua Driver in Jelly

Cua Driver lets agents read and operate native apps on the **Jelly host**.
It does not control the phone or laptop you open Jelly from. Connected Chrome
remains the browser tool; **Computer control** is still the human viewer.

## Set up

1. On macOS or Linux, follow the [Cua Driver quickstart](https://cua.ai/docs/cua-driver/quickstart).
   Jelly uses the CLI directly. No MCP registration or skill installation is
   needed. To install only the driver without connecting other agents:

   ```sh
   curl -fsSL https://cua.ai/driver/install.sh | bash -s -- --no-connect --no-test
   ```

2. As the same user that runs Jelly, run `~/.local/bin/cua-driver serve` in
   the graphical session. Keep it running or configure [login autostart](https://cua.ai/docs/cua-driver/guides/operate).
   Jelly also checks `/opt/homebrew/bin`, `/usr/local/bin` and `/usr/bin`.
3. In another terminal, run `~/.local/bin/cua-driver doctor`. Check warnings
   even if it exits successfully. On Mac, grant Accessibility and Screen
   Recording. Linux needs AT-SPI and X11 or XWayland. On Wayland the default
   backend sees only X11 clients. **Do not enable WinRects on GNOME 50**:
   the helper bundled with 0.86.0 warns of session crashes.
4. In **Settings → Agent desktop control**, select **Cua Driver**, turn on
   **Let agents control this computer**, and choose **Test connection**.
   This checks the same viewer and sign-in restrictions as the agent tool, then
   asks the daemon for `check_permissions`. It does not prove every app accepts input.

## Verify with an app

Open Calculator. On Linux with XWayland, close any existing Calculator first
and start `GDK_BACKEND=x11 gnome-calculator`. In a new Jelly run ask:

> Use cua_driver to click 6 × 7 = in Calculator. Read the displayed result
> from a fresh window snapshot.

Expect 42. `cua_driver` accepts a native `tool`, an `args` object, and optional
`describe: true` to inspect that tool's schema without acting. Jelly supplies
the driver session. Re-read the window after changes; snapshot tokens expire.

## Access and cleanup

The switch affects **all agents**. Screenshots and visible text can enter
model context and history. Native input can affect focus or other windows.
Jelly pauses native tool admission during human viewer use and pending sign-ins,
but this is not a security boundary for agents with shell access.

An interrupted viewer normally blocks native control until cleanup finishes.
On Linux, Jelly can still use the host desktop if it verifies an orphan belongs
only to an owned virtual X11 display from a previous boot, the original
processes and socket are gone, no viewer runtime remains, and there is no
uncertain authentication outcome. This does not clear the viewer lock. Never
delete the viewer’s cleanup records to restore access.

Switching providers in Settings turns access off. Disabling access blocks new
tool calls; it cannot undo dispatched actions or stop an independently running
daemon. To stop the daemon, use `cua-driver stop` or stop its login service.
Jelly never switches providers or retries an action automatically.
