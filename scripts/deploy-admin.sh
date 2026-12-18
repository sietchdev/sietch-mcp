#!/usr/bin/env bash
# Installs or updates the sietch.works admin panel (deploy/admin) on the server as the systemd service sietch-admin.
# First install needs the password once:  SIETCH_ADMIN_PASSWORD=... bash scripts/deploy-admin.sh
# Later updates (code only):              bash scripts/deploy-admin.sh
# Change the password:                    SIETCH_ADMIN_PASSWORD=new bash scripts/deploy-admin.sh
# Only a scrypt hash of the password goes to the server, into /etc/sietch-admin.env (root only).
set -euo pipefail
HOST="${SIETCH_SITE_HOST:-root@sietch.works}"
cd "$(dirname "$0")/.."
HASH=""
if [ -n "${SIETCH_ADMIN_PASSWORD:-}" ]; then
  HASH=$(printf '%s' "$SIETCH_ADMIN_PASSWORD" | node -e 'const c=require("crypto");let p="";process.stdin.on("data",d=>p+=d).on("end",()=>{const s=c.randomBytes(16);process.stdout.write("scrypt$"+s.toString("hex")+"$"+c.scryptSync(p,s,32).toString("hex"))})')
fi
tar -czf - -C deploy/admin server.mjs admin.html admin.js | ssh -o BatchMode=yes "$HOST" 'mkdir -p /opt/sietch-admin && tar -xzf - -C /opt/sietch-admin'
ssh -o BatchMode=yes "$HOST" "HASH='$HASH' bash -s" <<'REMOTE'
set -e
chmod 755 /opt/sietch-admin; chmod 644 /opt/sietch-admin/*
if [ -n "$HASH" ]; then umask 077; printf 'ADMIN_HASH=%s\n' "$HASH" > /etc/sietch-admin.env; fi
[ -f /etc/sietch-admin.env ] || { echo "No password set yet: run with SIETCH_ADMIN_PASSWORD=..." >&2; exit 1; }
cat > /etc/systemd/system/sietch-admin.service <<'UNIT'
[Unit]
Description=sietch.works admin panel (sets the CA shown on the site)
After=network.target

[Service]
ExecStart=/usr/bin/node /opt/sietch-admin/server.mjs
Environment=PORT=8811 SITE_ORIGIN=https://sietch.works
EnvironmentFile=/etc/sietch-admin.env
DynamicUser=yes
StateDirectory=sietch-admin
Restart=on-failure
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6
MemoryMax=128M

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable sietch-admin >/dev/null 2>&1
systemctl restart sietch-admin
sleep 1
systemctl is-active sietch-admin
REMOTE
