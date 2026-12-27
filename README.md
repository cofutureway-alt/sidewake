<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg" />
    <img src="docs/images/logo-light.svg" alt="Sidewake" width="340" />
  </picture>
</h1>

<p align="center">
  Install, update and renew apps on your iPhones from your own server.<br />
  One web page for the whole team. No jailbreak, no Mac.
</p>

<p align="center">
  <a href="https://github.com/cofutureway-alt/sidewake/actions/workflows/portal.yml"><img src="https://github.com/cofutureway-alt/sidewake/actions/workflows/portal.yml/badge.svg" alt="Portal checks" /></a>
  <a href="https://github.com/cofutureway-alt/sidewake/releases/latest"><img src="https://img.shields.io/github/v/release/cofutureway-alt/sidewake?color=087354&label=release" alt="Latest release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-087354" alt="MIT license" /></a>
  <img src="https://img.shields.io/badge/server-Windows%20%7C%20Linux-101D24" alt="Server runs on Windows and Linux" />
</p>

<p align="center">
  <a href="#try-the-demo">Try the demo</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#linux-vps">Run it on a VPS</a> ·
  <a href="#screenshots">Screenshots</a> ·
  <a href="#limits">Limits</a>
</p>

![Updating an app on an iPhone, then adding a new app from a download link](docs/images/demo.webp)

An app you sign with a free Apple ID stops opening after seven days. Sidewake signs it again before
that happens. It runs on a computer at home or on a VPS, talks to the iPhone over Wi-Fi or VPN, and
shows every app, version and phone on one page. Each person signs with their own Apple ID.

## What it can do

- **Renews by itself.** Apps are signed again before they expire. No cable and no app to open.
- **Adds an app from a link.** Paste the download address of an IPA. The name, icon, version and size
  are read from the file.
- **Keeps every version.** Update one app without touching the others, or go back to an older version.
- **Shows real progress.** Percent, megabytes sent and time left, where you started it.
- **Handles a team.** Accounts for administrators and members, a page for each iPhone, activity and
  system state.
- **Guides the first connection.** A 2 MB portable Windows app pairs the iPhone and stays with the
  person until the phone is connected.
- **Runs where you want.** Windows or Linux at home without a VPN, or a Linux VPS with WireGuard or
  AmneziaWG.

## Try the demo

The demo is the real portal with a pretend signing engine and made-up apps and phones. It needs only
[Node.js 24](https://nodejs.org): no iPhone, no Apple ID.

```sh
git clone https://github.com/cofutureway-alt/sidewake.git
cd sidewake/team-apps
npm ci
npm run build
npm run demo
```

The window shows the address, the sample accounts and two sample links to paste. The demo listens on
your computer only, installs nothing on a real iPhone and removes its data when you stop it. It shows
the VPN mode. For the Wi-Fi mode use `npm run demo -- --mode wifi`.

## How it works

```
 Browser                        Sidewake Connector for Windows
    |                              |  first pairing only, by cable
    v                              v
 Sidewake portal     web page, API, job queue          (team-apps/)
    |  on the server only, with a PIN
    v
 Engine              Apple sign-in, signing, install   (AltKeeper + engine/additions/)
    |  at home: the same Wi-Fi
    |  on a VPS: VPN (WireGuard or AmneziaWG)
    v
 iPhone
```

The engine is [AltKeeper](engine/README.md), a separate open source program under the MIT license. It
does the Apple sign-in, signing and installing. It is not part of this repository: Sidewake downloads
it on the first start and adds the few files the portal needs.

## Choose how to run it

| Where | Needs | Command |
| --- | --- | --- |
| Windows computer at home | Node.js 24 | `start.cmd` |
| Linux computer at home | Node.js 24 | `sh start.sh` |
| Linux computer at home, with Docker | Docker Engine with Compose, Node.js 24 | `docker compose --env-file .env -f deploy/compose.local.yaml up -d --build` |
| Linux VPS | Docker with Compose, WireGuard tools, Node.js 24, a domain with HTTPS, an open UDP port | `sudo sh deploy/install.sh` |

The server does not run on macOS. All ways start from a copy of the repository:

```sh
git clone https://github.com/cofutureway-alt/sidewake.git
cd sidewake
```

## Quick start

### Windows or Linux at home

1. Install [Node.js 24](https://nodejs.org) or later.
2. Start Sidewake.

   ```sh
   start.cmd        # Windows
   sh start.sh      # Linux
   ```

   The first start downloads AltKeeper, creates keys, builds the web page and starts the portal. It
   needs internet access.

3. Open `http://127.0.0.1:4311` and create the first administrator. There is no default password.

To open the portal from other devices at home, start with `--lan`. The window shows the address and
the setup token. This is plain HTTP, so use it only on a network you trust.

Sidewake first looks for a ready engine program in the release of this project. When there is none, it
builds the program from source once. That takes several minutes and needs [Rust](https://rustup.rs),
plus the Visual Studio C++ Build Tools on Windows or `build-essential` on Linux.

More: [Running Sidewake](team-apps/docs/running.md).

### Linux with Docker at home

```sh
cd team-apps
npm ci && npm run init:local
docker compose --env-file .env -f deploy/compose.local.yaml up -d --build
```

The image build downloads AltKeeper, so it needs internet access. The server needs no Rust.

Open `http://127.0.0.1:4311`. To open it from other devices, set `SIDEWAKE_LISTEN_HOST=0.0.0.0` in
`.env` and run the last command again. The setup token is in the log:

```sh
docker compose --env-file .env -f deploy/compose.local.yaml logs portal
```

More: [Running Sidewake](team-apps/docs/running.md).

### Linux VPS

Replace the two names with your own.

```sh
cd team-apps
npm ci
node deploy/configure.mjs --domain=apps.example.com --vpn-endpoint=vpn.example.com:51820
sudo sh deploy/install.sh
```

HTTPS comes from your own reverse proxy in front of port 4311. Open your domain and create the first
administrator with the setup token, `SIDEWAKE_SETUP_TOKEN` in `deploy/.env`.

More: [Deploying Sidewake](team-apps/deploy/README.md).

## Connect the first iPhone

The iPhone needs iOS 17 or later. You need its cable and a Windows computer once. That computer needs
Apple's USB driver, see [Do I need iTunes or iCloud?](#do-i-need-itunes-or-icloud).

If the Windows computer is not the server, open the portal there by its network address or domain,
not by `127.0.0.1`. The code you copy holds that address.

1. In the portal, choose Add iPhone and give it a name.
2. Download Sidewake Connector from the same page and open it. It needs no installation.
3. In the portal, choose Copy code. Go to the Connector. It takes the code from the clipboard.
4. Plug in the iPhone, unlock it, tap Trust and enter the passcode. The Connector pairs it.
5. Connect the network. The Connector and the portal both show the steps.
   - VPS (VPN): install AmneziaWG from the App Store on the iPhone. Scan the QR code, or type every
     field by hand. Name the tunnel, save it and turn it on.
   - At home (Wi-Fi): connect the iPhone to the Wi-Fi the server uses, unlock it and unplug the
     cable. No VPN app is needed.
6. Wait until the Connector says the iPhone is connected.
7. In the portal, sign in with the Apple account used for signing. Enter the six-digit code if Apple
   asks for it.
8. Choose Check now. Then install your first app.

If iOS asks for Developer Mode or asks you to trust a developer, follow the instruction on the phone.

## The Windows app

`Sidewake-Connector.exe` is a native Windows program, written in Rust. It is one portable file of
about 2 MB with nothing to install. It runs on Windows only.

It takes the code copied in the portal, pairs the iPhone over the cable and stays with you until the
phone is connected. In VPN mode it shows which VPN app to get, the QR code to scan or the fields to
type, and then checks the connection. In Wi-Fi mode it explains the Wi-Fi step.

Where to get it:

- From your portal, on the pairing step.
- From the [latest release](https://github.com/cofutureway-alt/sidewake/releases/latest).
- Built on Windows with Rust and the MSVC build tools:

  ```powershell
  powershell -ExecutionPolicy Bypass -File team-apps\connector\build.ps1
  ```

  The file is written to `team-apps\connector\bin\`.

Your portal sends people to the latest release. To serve the file yourself, copy it into
`team-apps/connector/bin/` (with Docker, before building the image) or set `SIDEWAKE_CONNECTOR_URL`.

The program is not code signed, so Windows may warn you when you open it. More for developers:
[connector/README.md](team-apps/connector/README.md).

## Do I need iTunes or iCloud?

- iCloud: no.
- The Windows computer you use for the cable: it needs Apple's USB driver. Install Apple Devices from
  the Microsoft Store, or iTunes.
- The server: needs neither, unless it is also the computer you use for the cable.

## Add an app by link

Administrators add apps to the library.

1. Open Add an app and paste the download link. Choose Get app.
2. The server downloads the IPA and reads the icon, name, version and size.
3. Check the details and publish. Or turn on Publish by itself before you start.

You can also choose an IPA file from your computer.

Links must use `http` or `https`, with at most 5 redirects, 1 GiB and 30 minutes. Share links from
Dropbox, Google Drive and GitHub work. Links to private addresses are refused. To allow them on a home
network, set `SIDEWAKE_ALLOW_PRIVATE_LINKS=1`. A new version of an app that is already in the library
is added to it. Older versions stay.

## Screenshots

The pictures show the demo, with its made-up apps and phones.

![The web page on a computer and on an iPhone, with the Windows app in front](docs/images/hero.webp)

| | |
| --- | --- |
| ![Home page with the apps and their expiry](docs/images/home.webp) | ![Page of one app with all its versions](docs/images/app.webp) |
| ![Adding an app from a download link](docs/images/import.webp) | ![Guided setup of an iPhone](docs/images/setup.webp) |
| ![List of iPhones with a seven-day line](docs/images/devices.webp) | ![Windows app asking the person to tap Trust](docs/images/windows-trust.webp) |
| ![Windows app showing how to add the VPN tunnel](docs/images/windows-vpn.webp) | ![Windows app after the iPhone has connected](docs/images/windows-ready.webp) |

On a phone:

<p>
  <img src="docs/images/phone-home.webp" width="280" alt="Home page on a phone" />
  <img src="docs/images/phone-app.webp" width="280" alt="App page on a phone" />
</p>

## Development

| Folder | Contents |
| --- | --- |
| `team-apps/web/` | Web page (React, TypeScript, Vite) |
| `team-apps/server/` | API, job queue, VPN agent (Node.js, SQLite) |
| `team-apps/tests/` | Portal tests |
| `team-apps/scripts/` | Start, demo, check and backup scripts |
| `team-apps/connector/` | Sidewake Connector for Windows (Rust) |
| `team-apps/deploy/` | Docker Compose and server setup |
| `engine/` | How AltKeeper is downloaded and built, and the files Sidewake adds to it |

In `team-apps/`:

| Command | Does |
| --- | --- |
| `npm run engine` | Download or build the engine into `engine/bin/` |
| `npm run dev` | API and web page with reload, without the engine |
| `npm run dev:full` | The same with the engine |
| `npm run check` | Syntax and type checks |
| `npm test` | Unit and integration tests |
| `npm run test:engine` | Contract test against the program in `engine/bin/` |
| `npm run build` | Build the web page into `dist/` |

With `npm run dev` the page is at `http://127.0.0.1:5173`.

The engine's own Rust tests, in the repository folder. `<folder>` is a folder for the prepared source:

```sh
node engine/source.mjs <folder>
cd <folder>
cargo test --locked
```

Windows app tests, on Windows, in `team-apps/connector/`:

```sh
cargo test --locked
```

The portal API is described in [team-apps/docs/api.md](team-apps/docs/api.md). The engine folder is
described in [engine/README.md](engine/README.md). See [CONTRIBUTING.md](CONTRIBUTING.md).

## Limits

- With a free Apple ID an app is signed for 7 days and must be renewed. Apple also limits how many
  apps and App IDs a free account can have.
- Signing and installing use private Apple protocols. Apple can change them and break Sidewake at any
  time.
- You need your own Apple ID. Sidewake does not provide one and does not get around Apple's limits.
- Install only apps you have the right to install, on devices you are allowed to manage.
- iPhones need iOS 17 or later.
- Renewal needs the server to be on and the iPhone to be reachable. The phone may need to be unlocked.
- Tests do not prove that signing or installing works on a real iPhone. Try it before you rely on it.
- The engine is a separate project. Sidewake uses one pinned version of it and changes that version
  only on purpose.
- Sidewake is not affiliated with Apple.

## Security

- The portal does not store Apple ID passwords. The engine keeps them, encrypted, so that it can renew
  apps. Whoever controls the server and its keys can use them.
- Pairing files and other stored secrets are encrypted. Keys are in `.env`. Keep `.env` private and
  keep a copy: without the keys the stored secrets cannot be read.
- The engine listens on the server only and needs a PIN. Never expose port 8787.
- The portal listens on the server only unless you change it. `--lan` is plain HTTP. On a VPS, put
  HTTPS in front.
- Signing in to Apple uses an anisette server. By default it is a public service run by others. You can
  set your own with `ALTKEEPER_ANISETTE_URL`.

Report security problems as described in [SECURITY.md](SECURITY.md).

## Upgrading an existing installation

Installations made before the project was called Sidewake keep working. The old `ETSAWAA_*` variable
names are still read, and so are the old database file and cookie (see
[legacy.mjs](team-apps/server/config/legacy.mjs)). Before you upgrade a server, back it up and follow
[Upgrading from an earlier installation](team-apps/deploy/README.md#upgrading-from-an-earlier-installation).

## Credits and license

Sidewake is made by Moamen Mohamed. It is under the MIT license, see [LICENSE](LICENSE).

The signing engine, AltKeeper, is a separate open source program under the MIT license. It is not
part of this repository. Its own license files are kept next to the program in `engine/bin/` (in the
Docker image, in `/usr/share/doc/altkeeper/`). See also the [Windows app's third-party list](team-apps/connector/THIRD-PARTY.md).
