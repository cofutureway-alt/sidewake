# Sidewake Connector

The Windows app of [Sidewake](../../README.md). It takes the code copied in the portal, pairs an
iPhone over the cable and stays with the person until the phone is connected. It is one portable
program with a native window (Direct2D). Nothing is installed. It runs on Windows only.

To use it, the computer needs Apple's USB driver: Apple Devices from the Microsoft Store, or iTunes.
The iPhone needs iOS 17 or later.

The portal address in the code must use `https`, unless it is this computer or a home network
address.

## Build

Needs:

- Windows.
- [Rust](https://rustup.rs) 1.95 or later, with the `x86_64-pc-windows-msvc` target.
- The MSVC build tools and the Windows SDK (Visual Studio C++ Build Tools).

In this folder:

```powershell
powershell -ExecutionPolicy Bypass -File build.ps1
```

The program is written to `bin\Sidewake-Connector.exe`. The C runtime is linked into it. To use a
cargo that is not on the path, add `-Cargo <path to cargo.exe>`.

The program is not code signed.

## Layout

| Path | Contents |
| --- | --- |
| `src/core/` | What happens: the code, the portal requests, the cable and the setup flow |
| `src/ui/` | The window and what it draws |
| `src/state.rs` | The data the core gives to the window, and the actions the window sends back |
| `src/main.rs` | Start of the program |
| `assets/` | Fonts and icon |

## Tests

```powershell
cargo test --locked
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
```

The tests need no iPhone and no portal.

## Preview mode

A debug build can show one sample state, to work on the window. It does not contact a portal or a
phone. Release builds ignore this.

```powershell
$env:SIDEWAKE_PREVIEW = "trust"
cargo run
```

The names are `code`, `code-problem`, `no-apple-devices`, `no-phone`, `locked`, `trust`, `pairing`,
`vpn`, `wifi`, `check`, `check-problem` and `ready`. See
[src/core/preview.rs](src/core/preview.rs). Remove the variable to run normally:

```powershell
Remove-Item Env:SIDEWAKE_PREVIEW
```

## Fonts and licences

The code is under the MIT license, see [LICENSE](../../LICENSE). The fonts `assets/Text.ttf` and
`assets/Display.ttf` are copyright Vercel, in collaboration with basement.studio, under the SIL Open
Font License 1.1, see [assets/OFL.txt](assets/OFL.txt). The crates and the Microsoft C runtime in the
program are listed in [THIRD-PARTY.md](THIRD-PARTY.md).
