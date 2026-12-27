# Sidewake portal

The web portal of [Sidewake](../README.md): accounts, app library, devices, VPN profiles and the job
queue that asks the engine to install and renew apps. This page is for developers. To run Sidewake,
see [Running Sidewake](docs/running.md) or [Deploying Sidewake](deploy/README.md).

## Run it

Node.js 24 or later. All commands run in `team-apps/`.

```sh
npm ci
npm run build
npm run demo          # made-up apps and phones, no iPhone needed
```

With the real engine, which is AltKeeper, a separate program (see [engine](../engine/README.md)):

```sh
npm run engine        # only downloads or builds the engine
npm run local         # gets the engine if missing, creates keys, starts on http://127.0.0.1:4311
```

`npm start` runs only the API. `npm run dev` runs the API and the web page with reload, at
`http://127.0.0.1:5173`. `npm run dev:full` adds the engine.

## Layout

| Path | Contents |
| --- | --- |
| `web/` | Web page |
| `server/` | API, job queue, engine client, VPN, mail |
| `tests/` | Tests |
| `scripts/` | Setup, start, demo, check and backup scripts |
| `connector/` | [Sidewake Connector for Windows](connector/README.md) |
| `packaging/` | Windows and source delivery packages |
| `deploy/` | [Server deployment](deploy/README.md) |
| `docs/api.md` | [API contract](docs/api.md). Change it first, then the code |

Run one API process for each database. Several processes sharing one SQLite database are not
supported.

## Backup and restore

Stop the portal and the engine first. `SIDEWAKE_BACKUP_KEY` in `.env` encrypts the archive.

```sh
npm run backup -- --source=.data --output=../backups/team.backup
npm run restore -- --input=../backups/team.backup --target=../restored-data
```

Restore writes only to a new folder. Keep `.env` somewhere safe and separate: without its keys the
stored secrets cannot be read. For a Docker server see [deploy/README.md](deploy/README.md).

## Checks

```sh
npm run check
npm test
npm run build
npm run test:engine   # needs the program in ../engine/bin/
```

The tests use temporary data. They do not sign in to Apple or install anything on an iPhone.
