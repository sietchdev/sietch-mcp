#!/usr/bin/env bash
# Rebuilds the public site and uploads it to sietch.works. Needs SSH access as root to the server.
# Usage: bash scripts/deploy-site.sh
set -euo pipefail
HOST="${SIETCH_SITE_HOST:-root@sietch.works}"
cd "$(dirname "$0")/.."
node scripts/build-site.mjs
tar -czf - -C site-dist . | ssh -o BatchMode=yes "$HOST" '
  set -e
  tmp=$(mktemp -d /var/www/.sietch.works.XXXX)
  tar -xzf - -C "$tmp"
  find "$tmp" -type d -exec chmod 755 {} +; find "$tmp" -type f -exec chmod 644 {} +
  rm -rf /var/www/sietch.works.old
  mv /var/www/sietch.works /var/www/sietch.works.old && mv "$tmp" /var/www/sietch.works
  rm -rf /var/www/sietch.works.old
  echo deployed'
echo "https://sietch.works/ -> $(curl -s -o /dev/null -w "%{http_code}" https://sietch.works/)"
