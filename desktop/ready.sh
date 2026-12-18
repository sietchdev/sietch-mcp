#!/usr/bin/env bash
# Exit 0 once the display, Chromium DevTools and the VNC bridge all answer.
xdpyinfo -display :99 >/dev/null 2>&1 || exit 1
curl -sf --max-time 2 http://127.0.0.1:9222/json/version >/dev/null || exit 1
(exec 3<>/dev/tcp/127.0.0.1/6080) 2>/dev/null || exit 1
exit 0
