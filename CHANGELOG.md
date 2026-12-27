# Changelog

## 2.0.0

The project is now Sidewake: a self-hosted portal for iPhone apps, using AltKeeper as its
signing engine.

### Added
- Web page rebuilt from zero: home, library, a page for each app with every version, one page for
  each iPhone, guided setup, activity, team and system.
- Add an app from a download link or a file. The icon, name, version and size are read from the IPA.
  It can publish itself.
- Install progress with percent, megabytes and time left.
- Wi-Fi mode without a VPN, for a server at home. VPN mode for a Linux VPS.
- The server runs on Windows and Linux. `start.cmd`, `start.sh` and a Docker Compose file for a
  computer at home. macOS is not supported by the portal.
- Demo mode with made-up apps and phones: `npm run demo`.

### Changed
- Sidewake Connector is a new Windows app written in Rust, in one portable file. It stays with the
  person until the iPhone is connected.
- The portal and its documentation are in English.
- The engine for Windows is one file that needs no Visual C++ redistributable.
- A local start takes a free port for the engine when 8787 is used by another program.

### Engine
- The engine is no longer in the repository. It is AltKeeper, a separate open source program under the
  MIT license, and it is downloaded on the first start. The files Sidewake adds to it are in
  `engine/`.

### Upgrading
- The old `ETSAWAA_*` variable names are still read. See "Upgrading from an earlier installation" in
  the [deployment guide](team-apps/deploy/README.md).
