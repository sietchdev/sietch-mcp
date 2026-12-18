#!/usr/bin/env bash
# Chromium with a profile on the persistent home volume. The container is the
# sandbox, so Chromium's own sandbox (which needs extra capabilities) is off.
set -euo pipefail
until xdpyinfo -display :99 >/dev/null 2>&1; do sleep 0.2; done
PROFILE="$HOME/.config/chromium-agent"
mkdir -p "$PROFILE"
# a crash or a stop can leave a lock behind; the volume outlives the container
rm -f "$PROFILE/SingletonLock" "$PROFILE/SingletonSocket" "$PROFILE/SingletonCookie"
exec chromium \
  --no-sandbox \
  --user-data-dir="$PROFILE" \
  --remote-debugging-address=127.0.0.1 \
  --remote-debugging-port=9222 \
  --no-first-run --no-default-browser-check \
  --password-store=basic \
  --force-renderer-accessibility \
  --disable-dev-shm-usage \
  --start-maximized \
  --window-size=1440,900 \
  about:blank
