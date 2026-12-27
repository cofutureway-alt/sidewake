# Deploying Sidewake

One Linux server, one portal process. The services use the host network, so this setup is for Linux
and not for Docker Desktop.

## What runs

- `portal`: web page, API and job queue. No network administration rights.
- `engine`: signing and installing, on `127.0.0.1:8787`, protected by a PIN, with its own data and key.
  The engine is AltKeeper, a separate open source program under the MIT license. Its image is built
  from [`engine/Dockerfile`](../../engine/Dockerfile).
- `vpn-agent`: reads the list of public keys and applies it to one dedicated WireGuard interface. It
  has `NET_ADMIN` and no access to user data. Do not manage that interface by hand.

HTTPS is not included. Put your own reverse proxy in front of port 4311. [`Caddyfile`](Caddyfile) is
an example for Caddy installed on the same host. Never expose ports 4311 or 8787 to the internet.

## Requirements

- Docker with Compose, WireGuard tools and Node.js 24.
- Internet access while the images are built. The server needs no Rust.
- A domain name that points to the server, with HTTPS.
- A UDP port open for WireGuard.

## Install

From `team-apps/`:

```sh
npm ci
node deploy/configure.mjs --domain=apps.example.com --vpn-endpoint=vpn.example.com:51820
sudo sh deploy/install.sh
```

`configure.mjs` creates `deploy/.env` with random keys and `deploy/runtime/wg-sidewake.conf`. It
refuses to overwrite existing keys. `install.sh` sets up the WireGuard interface and starts the
services.

Open the domain and create the first administrator. It asks for the setup token,
`SIDEWAKE_SETUP_TOKEN` in `deploy/.env`.

The VPN network is `10.77.0.0/24`. If you already use it, set `SIDEWAKE_WG_PREFIX` to another private
`10.x.x` prefix and change `Address` in the WireGuard file to match, before the first start. The
client profile routes only the server's VPN address; no internet forwarding or NAT is needed. Do not
block TCP from the server to the iPhone's VPN address: the connection starts on port 49152 and then
uses other ports.

## Settings in `deploy/.env`

| Variable | Meaning |
| --- | --- |
| `SIDEWAKE_ORIGIN` | Public HTTPS address of the portal |
| `SIDEWAKE_LISTEN_HOST` | Address the portal listens on. Default `127.0.0.1` |
| `SIDEWAKE_TRUST_PROXY` | Which proxy to trust for the client address. Default `loopback` |
| `SIDEWAKE_MASTER_KEY`, `ALTKEEPER_VAULT_KEY` | Encryption keys of the portal and the engine |
| `ALTKEEPER_PIN` | PIN between portal and engine |
| `SIDEWAKE_SETUP_TOKEN` | Needed to create the first administrator |
| `SIDEWAKE_BACKUP_KEY` | Encrypts backups |
| `SIDEWAKE_WG_PUBLIC_KEY`, `SIDEWAKE_WG_ENDPOINT`, `SIDEWAKE_WG_PREFIX` | VPN server |
| `SIDEWAKE_WG_INTERFACE` | Interface managed by the VPN agent. Default `wg-sidewake` |
| `SIDEWAKE_WG_TOOL` | `wg`, or `awg` for AmneziaWG |
| `SIDEWAKE_AWG_*` | AmneziaWG parameters (`JC`, `JMIN`, `JMAX`, `S1`, `S2`, `H1` to `H4`) |
| `SIDEWAKE_CONNECTOR_URL` | `https://` address of the Windows app. Default: this project's latest release |
| `SIDEWAKE_ALLOW_PRIVATE_LINKS` | `1` allows importing links to private addresses |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_FROM`, `SMTP_USER`, `SMTP_PASSWORD` | E-mail, optional |
| `ALTKEEPER_ANISETTE_URL`, `ENGINE_NO_LOCAL_ANISETTE` | Anisette server used for Apple sign-in |

If the reverse proxy runs in a container and reaches the host through a Docker bridge, set
`SIDEWAKE_LISTEN_HOST` to the host's address on that bridge and `SIDEWAKE_TRUST_PROXY` to the bridge
subnet. Keep that address closed to the internet.

For e-mail use `SMTP_SECURE=1` for direct TLS, or `0` for STARTTLS. Without SMTP, notifications stay
in the portal.

With `ALTKEEPER_ANISETTE_URL` empty the engine uses its default Anisette service. Set it to use your
own, or set `ENGINE_NO_LOCAL_ANISETTE=0` and `ALTKEEPER_ANISETTE_URL=http://127.0.0.1:8788` to run the
built-in one, which downloads its libraries on first start and listens on this computer only.

## Operate

```sh
cd deploy
docker compose --env-file .env -f compose.yaml ps
docker compose --env-file .env -f compose.yaml logs --tail=100 portal engine vpn-agent
```

Data is in `deploy/runtime/portal` and `deploy/runtime/engine`. Keys are in `deploy/.env`; the
WireGuard private key is in `deploy/runtime/` and `/etc/wireguard/`. Keep them private.

## Backup and restore

Stop the services first. From `team-apps/`:

```sh
docker compose --env-file deploy/.env -f deploy/compose.yaml down
DOTENV_CONFIG_PATH=deploy/.env npm run backup -- --source=deploy/runtime --output=/secure-backups/team.backup
```

The archive does not contain `deploy/.env`. Store it separately. Restore into a new folder:

```sh
DOTENV_CONFIG_PATH=deploy/.env npm run restore -- --input=/secure-backups/team.backup --target=/secure-restore/runtime
```

Check the files before pointing the services at the restored folder, keep the original keys, and give
`portal` and `engine` to user `10001`. A job that was running when the services stopped can show as
needing review: check the iPhone before asking again.

## Upgrading from an earlier installation

Installations made before the project was called Sidewake use `ETSAWAA_*` variable names, the Compose
project `etsawaa-team-apps` and the interface `wg-etsawaa`. The old variable names are still read.
Your data and keys stay the same. The engine image is now built from `engine/Dockerfile`, so the server
needs internet access during the build. Do this:

1. Back up first, as described above, with `npm run backup` and the services stopped. Keep a separate
   copy of `deploy/.env`.
2. Keep your `deploy/.env` and `deploy/runtime/`. Do not run `configure.mjs`.
3. Add this line to `deploy/.env`:

   ```
   SIDEWAKE_WG_INTERFACE=wg-etsawaa
   ```

4. If you relied on the earlier built-in listen address and trusted proxy, add them now. The default is
   loopback, so a reverse proxy in a container would no longer reach the portal. Set
   `SIDEWAKE_LISTEN_HOST` and `SIDEWAKE_TRUST_PROXY` to the values you used.
5. Keep the old Compose project name by passing it with `-p`, so the running containers are replaced
   instead of a second set being started on the same ports:

   ```sh
   sudo sh deploy/install.sh -p etsawaa-team-apps
   ```

   Pass `-p etsawaa-team-apps` to every later `docker compose` command too, or add
   `COMPOSE_PROJECT_NAME=etsawaa-team-apps` to `deploy/.env`.
6. People now get the Windows app from this project's latest release. To serve it yourself, put the new
   `Sidewake-Connector.exe` in `connector/bin/` before building the image.

## Check with a real iPhone

Automated tests do not prove that signing or installing works. Before giving accounts to others:

1. HTTPS and the WireGuard port work, and the portal shows the signing service and the network online.
2. With a member account: pair over USB with the connector, then unplug.
3. Sign in with Apple, try a wrong and then a right verification code, and check that the password does
   not appear in logs.
4. Import the VPN profile and run a device check. Wireless pairing needs iOS 17 or later. A WireGuard
   handshake alone does not show that the phone's services are reachable.
5. Install an app and open it on the iPhone. Follow any Developer Mode or trust prompt.
6. Renew it and confirm that the expiry date moved forward.
7. Try another Wi-Fi network, a locked phone, and a restart of the services during a job.
8. Check that one member cannot see another's devices, and that removing a device removes its VPN peer.
9. Restore a backup into a new folder and open it with the original keys.

The Windows programs are not code signed.
