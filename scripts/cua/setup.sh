#!/bin/bash
# Linux only. No downloads, root changes, desktop login or TCP listener.
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
[[ $(uname -s) == Linux && $UID != 0 ]] || { echo 'Run as the Linux Jelly user.' >&2; exit 1; }
units="$HOME/.config/systemd/user"
lib="$HOME/.local/libexec"
bin="$HOME/.local/bin"
runtime="/run/user/$UID"
exec 9>"$runtime/jelly-cua-setup.lock"
flock -w 25 9
if [[ ${1:-} = --ensure && -f "$units/jelly-cua-driver.service" && -f "$units/jelly-cua-desktop.service" ]]; then
  systemctl --user start jelly-cua-desktop.service jelly-cua-driver.service
  exit 0
fi
for cmd in systemctl systemd-notify busctl dbus-daemon openbox xdpyinfo xprop xauth mcookie xset xsetroot; do
  command -v "$cmd" >/dev/null || { echo "Missing $cmd" >&2; exit 1; }
done
[[ -e /usr/share/dbus-1/services/org.a11y.Bus.service ]] || { echo 'Install at-spi2-core.' >&2; exit 1; }
driver=${2:-"$bin/cua-driver"}
xvfb=/usr/bin/Xvfb
[[ -x $xvfb ]] || xvfb="${3:-${JELLY_DATA_DIR:-$(cd ../.. && pwd)/.jelly}}/runtime/usr/bin/Xvfb"
[[ $driver = /* && -x $driver && -x $xvfb ]] || { echo 'Install cua-driver and Xvfb.' >&2; exit 1; }
mkdir -p "$bin" "$lib" "$units"
if [[ ! -f "$units/jelly-cua-desktop.service" && -e /tmp/.X11-unix/X88 ]]; then
  echo 'Display :88 is already in use. Refusing to take it over.' >&2
  exit 1
fi
install -m 700 jelly-desktop "$bin/"
install -m 700 jelly-cua-desktop "$lib/"
ln -sfnT "$driver" "$lib/jelly-cua-driver"
ln -sfnT "$xvfb" "$lib/jelly-cua-xvfb"
install -m 600 jelly-cua-desktop.service jelly-cua-driver.service "$units/"
systemctl --user daemon-reload
systemctl --user enable jelly-cua-desktop.service
systemctl --user start jelly-cua-desktop.service jelly-cua-driver.service
echo 'Jelly desktop enabled. Use ~/.local/bin/jelly-desktop APP for native GUI applications.'
