# The desktop guest: Xvfb + Openbox on :99, Chromium with DevTools, VNC through
# noVNC/websockify, xdotool and ImageMagick for input and screenshots, AT-SPI for
# the accessibility tree. Everything runs as the unprivileged user "agent".
FROM debian:trixie-slim

ENV DEBIAN_FRONTEND=noninteractive \
    LANG=C.UTF-8 \
    DISPLAY=:99 \
    HOME=/home/agent \
    DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/dbus-session \
    NO_AT_BRIDGE=0

RUN apt-get update && apt-get install -y --no-install-recommends \
      xvfb x11-utils openbox x11vnc novnc python3-websockify \
      chromium fonts-noto-core fonts-noto-color-emoji \
      xdotool imagemagick socat supervisor \
      dbus dbus-x11 at-spi2-core python3-pyatspi gir1.2-atspi-2.0 \
      ca-certificates curl git less nano unzip xz-utils procps \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --uid 1000 --shell /bin/bash agent

COPY --chmod=0755 ready.sh start-chromium.sh /opt/kd/
COPY ui-tree.py supervisord.conf /opt/kd/

# A named volume mounted on /home/agent starts as a copy of this directory.
# /snaps is where the snapshot volume mounts in helper containers; owning it lets "agent" write there.
RUN mkdir -p /home/agent/Downloads /home/agent/.config /snaps && chown -R agent:agent /home/agent /snaps

USER agent
WORKDIR /home/agent
EXPOSE 6080 9223
HEALTHCHECK --interval=10s --timeout=4s --start-period=20s CMD /opt/kd/ready.sh
CMD ["supervisord", "-n", "-c", "/opt/kd/supervisord.conf"]
