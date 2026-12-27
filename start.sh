#!/bin/sh
# Starts Sidewake on this Linux computer. Add --lan to open it from other devices.
set -eu
cd "$(dirname "$0")/team-apps"
need='Install Node.js 24 or later from https://nodejs.org and run this again.'
command -v node >/dev/null 2>&1 || { echo "Node.js is missing. $need"; exit 1; }
node -e 'process.exit(parseInt(process.versions.node, 10) >= 24 ? 0 : 1)' ||
  { echo "Node.js $(node -v) is too old. $need"; exit 1; }
[ -d node_modules ] || npm ci
exec npm run local -- "$@"
