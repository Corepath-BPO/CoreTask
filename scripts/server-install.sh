#!/usr/bin/env bash
# =============================================================================
# CoreTask — prepare a server to install releases by itself (run once, as root)
# =============================================================================
# Run from a copy of the deploy bundle (this script's parent directory holds
# `scripts/` and `infrastructure/`). It installs the release manager and its
# timers and opens the firewall for SSH and the web. It does not start the
# timers unless the two things they need are in place:
#
#   /opt/coretask/.env.production     filled in from .env.production.example
#   `docker login ghcr.io`            with a token that may read the packages
#
# Safe to run again. `--refresh` is what a release runs after installing itself:
# scripts, units and timers only. See docs/architecture/production.md.
# =============================================================================
set -Eeuo pipefail

HOME_DIR=/opt/coretask
BUNDLE=$(cd "$(dirname "$0")/.." && pwd)

mkdir -p "$HOME_DIR/state" "$HOME_DIR/backups"
chmod 700 "$HOME_DIR"

install -m 755 "$BUNDLE/scripts/coretask-release.sh" /usr/local/bin/coretask-release
install -m 755 "$BUNDLE/scripts/coretask-ops.py" /usr/local/bin/coretask-ops
install -m 644 "$BUNDLE"/infrastructure/systemd/coretask-*.service \
  "$BUNDLE"/infrastructure/systemd/coretask-*.timer /etc/systemd/system/
systemctl daemon-reload

# What a release does to itself once it is running: the scripts and units
# above, and any timer this release added. The firewall and the environment
# file are a person's to change after the first install.
if [ "${1:-}" = "--refresh" ]; then
  systemctl enable --now coretask-release.timer coretask-backup.timer coretask-watch.timer
  exit 0
fi

if [ ! -f "$HOME_DIR/.env.production" ]; then
  install -m 600 "$BUNDLE/.env.production.example" "$HOME_DIR/.env.production"
  echo "Wrote $HOME_DIR/.env.production from the template — fill in every <placeholder>."
fi

if command -v ufw >/dev/null 2>&1; then
  ufw allow 22/tcp >/dev/null
  ufw allow 80/tcp >/dev/null
  ufw allow 443/tcp >/dev/null
  ufw allow 443/udp >/dev/null
  ufw --force enable >/dev/null
  echo "Firewall: 22, 80 and 443 open, everything else closed."
fi

if grep -q '^[A-Z_]*=.*<.*>' "$HOME_DIR/.env.production"; then
  echo "Not starting the timers: $HOME_DIR/.env.production still has <placeholders>:"
  grep '^[A-Z_]*=.*<.*>' "$HOME_DIR/.env.production" | cut -d= -f1 | sed 's/^/  /'
  echo "Fill them in, then run this script again."
  exit 0
fi

systemctl enable --now coretask-release.timer coretask-backup.timer coretask-watch.timer
echo "Timers started. Follow a release with: journalctl -u coretask-release -f"
