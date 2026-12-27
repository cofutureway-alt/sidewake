#!/bin/sh
# Usage: sh install.sh [docker compose options, for example -p <old project name>]
set -eu
cd "$(dirname "$0")"
[ "$(id -u)" -eq 0 ] || { echo 'Run as root on the deployment host.'; exit 1; }
[ -f .env ] || { echo 'Run configure.mjs with the real domain and VPN endpoint first.'; exit 1; }
command -v docker >/dev/null
command -v wg-quick >/dev/null

# Reads one value from .env without executing the file.
setting() { sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r"'\'''; }
iface=$(setting SIDEWAKE_WG_INTERFACE)
[ -n "$iface" ] || iface=$(setting ETSAWAA_WG_INTERFACE)
if [ -z "$iface" ]; then
  iface=wg-sidewake
  if [ -f runtime/wg-etsawaa.conf ] && [ ! -f runtime/wg-sidewake.conf ]; then
    echo 'This is an earlier installation. Read "Upgrading from an earlier installation" in README.md,'
    echo 'add SIDEWAKE_WG_INTERFACE=wg-etsawaa to .env and pass the old project name with -p.'
    exit 1
  fi
fi

if ip link show "$iface" >/dev/null 2>&1; then
  echo "$iface already exists. Check that its public key matches deploy/.env."
else
  [ -f "runtime/$iface.conf" ] || { echo "runtime/$iface.conf is missing. Run configure.mjs first."; exit 1; }
  install -d -m 700 /etc/wireguard
  install -m 600 "runtime/$iface.conf" "/etc/wireguard/$iface.conf"
  systemctl enable --now "wg-quick@$iface"
fi
chown -R 10001:10001 runtime/portal runtime/engine
chmod 700 runtime/portal runtime/portal/vpn runtime/engine
docker compose --env-file .env -f compose.yaml "$@" up -d --build
echo 'Services started. Open your HTTPS domain to create the first administrator, then test with a real iPhone.'
