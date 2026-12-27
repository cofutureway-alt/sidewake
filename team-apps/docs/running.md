# Running Sidewake

The server runs on Windows, Linux or a Linux VPS. macOS is not supported.

| Where the server is | Way to run it | How phones are reached |
| --- | --- | --- |
| A Windows or Linux computer at home | `start.cmd` / `start.sh` | Same Wi-Fi, no VPN |
| A Linux computer at home, with Docker | `deploy/compose.local.yaml` | Same Wi-Fi, no VPN |
| A Linux VPS | `deploy/compose.yaml` + `install.sh` | VPN |

## Windows or Linux, without Docker

Needs:

- [Node.js 24](https://nodejs.org) or later.
- Internet access on the first start.

The signing engine is AltKeeper, a separate open source program under the MIT license. You do not
fetch it by hand: the first start downloads it into `engine/bin/`. It first tries the ready build from
this project's release. When there is none, it builds from source once, which takes several minutes
and needs [Rust](https://rustup.rs), plus the Visual Studio C++ Build Tools on Windows (the Rust
installer offers them) or `build-essential` on Linux. To use a program of your own, set
`SIDEWAKE_ENGINE_BIN` in `team-apps/.env` to its path; then nothing is downloaded.

Start it:

- Windows: double-click `start.cmd`.
- Linux: `sh start.sh`.

The first start installs dependencies, creates keys in `team-apps/.env`, gets the engine, builds the
web page and starts the server at <http://127.0.0.1:4311>. Existing keys are never replaced. Stop with Ctrl+C.

With Node installed the same is `npm ci` once, then `npm run local`, in `team-apps/`. The web page is
built only when `dist/` is missing: run `npm run build` after an update. Do not copy `node_modules`
between Windows and Linux.

### Opening it from other devices at home

```
start.cmd --lan
sh start.sh --lan
npm run local -- --lan
```

The window shows the addresses to open, such as `http://192.168.1.20:4311`, and, until the first
administrator exists, the setup token that account needs. To make this permanent put
`SIDEWAKE_LISTEN_HOST=0.0.0.0` in `team-apps/.env`.

This is plain HTTP: anybody on the network who can watch the traffic can read passwords. Use it only
on a network you trust, and never open this port to the internet.

## Linux with Docker, at home

Needs Docker Engine with Compose (not Docker Desktop: the services use the host network) and Node.js
24 to create the keys. The image build downloads the engine, so it needs internet access. From
`team-apps/`:

```sh
npm ci && npm run init:local
docker compose --env-file .env -f deploy/compose.local.yaml up -d --build
```

Open <http://127.0.0.1:4311>. For other devices, set `SIDEWAKE_LISTEN_HOST=0.0.0.0` in `.env`, run
the second command again and read the addresses and setup token with
`docker compose --env-file .env -f deploy/compose.local.yaml logs portal`.

Data is in Docker volumes; `down` keeps it, `down -v` deletes it.

## Linux VPS

Needs Docker with Compose, WireGuard tools (`wg-quick`), Node.js 24, a domain name with HTTPS and an
open UDP port. The image build downloads the engine, so it needs internet access. From `team-apps/`:

```sh
npm ci
node deploy/configure.mjs --domain=apps.example.com --vpn-endpoint=vpn.example.com:51820
sudo sh deploy/install.sh
```

HTTPS is your own reverse proxy in front of port 4311 ([example](../deploy/Caddyfile)). AmneziaWG,
backups and upgrades are in [`deploy/README.md`](../deploy/README.md).

## The Windows app

Users download `Sidewake-Connector.exe` from the portal. Without any setting the portal sends them to
the latest release of this project. To serve it yourself, do one of these:

- Copy the exe into `team-apps/connector/bin/`. Take it from a release, or build it on Windows with
  `connector/build.ps1`. With Docker, do this before building the image.
- Set `SIDEWAKE_CONNECTOR_URL` to your own address. Only `https://` is accepted.

A copied exe is used before the address.

## Apple software on Windows

Only the computer that pairs a phone with the cable needs Apple's USB driver: install **Apple
Devices** from the Microsoft Store, or iTunes. The server does not need either (it never uses USB),
unless it is also that computer. iCloud is not needed: the engine gets Apple's sign-in data from an
anisette server over HTTPS.

## Firewall

| Port | Where | When |
| --- | --- | --- |
| TCP 4311, incoming | Portal | `--lan` or `SIDEWAKE_LISTEN_HOST` on a home computer |
| UDP 5353 (mDNS), local network | Engine | Wi-Fi mode, to find phones |
| TCP 80 and 443, incoming | Your reverse proxy | VPS |
| UDP port of `SIDEWAKE_WG_ENDPOINT` (51820 above), incoming | WireGuard | VPS |

- Never open 8787 (engine). It listens on this computer only. When another program already uses 8787,
  `start.cmd` and `start.sh` take a free port for the engine by themselves.
- The server connects to the phone on TCP 49152 and then other ports: do not block outgoing traffic
  to the local network or the VPN. It also needs outgoing HTTPS (Apple and the anisette server).
- When Windows asks about Node.js or the engine, allow them on private networks only.
- In Wi-Fi mode the phone and the server must be on the same network. Guest networks and "client
  isolation" on the router stop it.

## Settings

In `team-apps/.env` (on a VPS: `deploy/.env`). Restart after a change.

| Variable | What it does |
| --- | --- |
| `SIDEWAKE_NETWORK` | `wifi` or `vpn`. `init:local` writes `wifi`; `compose.yaml` uses `vpn` |
| `SIDEWAKE_LISTEN_HOST` | Address the portal listens on. Default `127.0.0.1`; `0.0.0.0` is the network |
| `SIDEWAKE_SETUP_TOKEN` | Asked for by the first-administrator page on a network or production portal |
| `SIDEWAKE_ORIGIN` | Public HTTPS address. Required on a VPS |
| `SIDEWAKE_MASTER_KEY` | Encrypts stored pairings. Losing it loses them |
| `SIDEWAKE_BACKUP_KEY` | Encrypts backups. Keep a copy elsewhere |
| `SIDEWAKE_CONNECTOR_URL` | `https://` address of the Windows app. Default: this project's latest release |
| `SIDEWAKE_ENGINE_BIN` | Path of an engine program of your own. When set, nothing is downloaded |
| `SIDEWAKE_DATA_DIR` | Portal data. Default `.data` |
| `SIDEWAKE_TRUST_PROXY` | Which reverse proxy to trust (production). Default `loopback` |
| `SIDEWAKE_WG_*`, `SIDEWAKE_AWG_*` | VPN server, `vpn` mode only |
| `PORT` | Portal port. Default 4311 |
| `ALTKEEPER_PIN`, `ALTKEEPER_VAULT_KEY` | Secret between portal and engine; engine encryption key |
