# Engine

Sidewake signs and installs apps with AltKeeper, a separate open source program under the MIT license.
Its source is not in this repository. This folder downloads one pinned version of it and adds what the
portal needs. To run Sidewake you do not need anything here: the first start does it.

## Files

| File | What it does |
| --- | --- |
| `engine.json` | The AltKeeper version, its download address and the digest the download must match |
| `additions/` | Sidewake's own files: the portal API, Apple account details for the portal, and the encryption of stored secrets |
| `changes.mjs` | The small edits to AltKeeper that connect those files |
| `source.mjs <folder>` | Downloads the source, checks it and prepares it in `<folder>` |
| `get.mjs [--build]` | Puts the program and AltKeeper's license files into `engine/bin/` |
| `Dockerfile` | The same inside Docker, for a server without Rust. The build needs internet access |

`get.mjs` first tries the ready build from this project's release of the same version. Otherwise, or
with `--build`, it builds from source. Building needs [Rust](https://rustup.rs), plus the Visual Studio
C++ Build Tools on Windows or `build-essential` on Linux, and takes several minutes once. `engine/bin/`
is ignored by git.

`npm run engine` in `team-apps/` runs this step. `SIDEWAKE_ENGINE_BIN` points to a program of your own,
and then a start downloads nothing.

## Tests

The portal against the program in `engine/bin/`, in `team-apps/`:

```sh
npm run test:engine
```

The engine's own Rust tests, in the repository folder:

```sh
node engine/source.mjs <folder>
cd <folder>
cargo test --locked
```

## Move to a newer AltKeeper version

1. Change the version, the download address and the digest in `engine.json`.
2. Run `node engine/source.mjs <folder>`.
3. Repair the edits in `changes.mjs` that no longer match, and the files in `additions/` if needed.
4. Run `cargo test --locked` in `<folder>`.
5. Run `node engine/get.mjs --build`, then `npm run test:engine` in `team-apps/`.
6. Try signing and installing on a real iPhone.

## License rule

Whoever hands out the built program must keep AltKeeper's license files with it. `get.mjs` puts them
next to the program in `engine/bin/`; the Docker image has them in `/usr/share/doc/altkeeper/`.
