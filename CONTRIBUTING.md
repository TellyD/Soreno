# Contributing to Soreno

To use Soreno without building it, see [Get started](README.md#get-started).
For repository conventions, see [AGENTS.md](AGENTS.md).

## Development

Soreno uses Tauri 2, React, TypeScript, Rust and SQLite. Install Node.js at
the version in [`.nvmrc`](.nvmrc), npm, Rust/Cargo via [rustup](https://rustup.rs/)
and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/):

- **Windows**: C++ build tools and WebView2.
- **macOS**: Xcode.
- **Linux**: WebKitGTK 4.1. On Debian or Ubuntu, install
  `libwebkit2gtk-4.1-dev libxdo-dev libssl-dev librsvg2-dev`.

**Close the installed app first.** Native development uses the same
[profile](#local-data), including your existing vaults. From the root of
the clone, in a native terminal:

```sh
npm ci
npm run tauri -- dev
```

`npm run dev` (or `npm run build && npm run preview`) only serves the frontend
in a browser: SQLite storage, attachments, Codex and agent sessions require the
app. Commands suffixed with `:windows` build the Windows app from WSL;
`npm run dev:windows` uses a separate profile (`com.soreno.notes.dev`).

## Native builds

- **Windows**: `npm run tauri -- build`, artifacts in `src-tauri/target/release/`
  (installers under `bundle/`).
- **macOS**: `rustup target add aarch64-apple-darwin x86_64-apple-darwin`, then
  `npm run build:mac` (universal `.app` and `.dmg` in
  `src-tauri/target/universal-apple-darwin/release/bundle/`). Unlike release
  DMGs, these local builds are ad hoc signed, without notarization: macOS asks
  you to allow them explicitly.
- **Linux**: `npm run build:linux`, AppImage, `.deb` and `.rpm` in
  `src-tauri/target/release/bundle/`.

## Linux setup

Linux releases require glibc 2.35 or later (Ubuntu 22.04, Debian 12, Fedora 39
or newer). Soreno checks for updates automatically. Click the new version in
the status bar to download and install it.

- **`.deb` and `.rpm`**: use the system's WebKitGTK 4.1. The package manager
  installs dependencies. Installation and updates require administrator rights.
- **AppImage**: bundles WebKitGTK, which may be incompatible with your graphics
  stack. On Fedora, prefer the `.rpm`. Make the AppImage executable with
  `chmod +x` before running it. If prompted, install FUSE 2 following the
  [AppImage guide](https://docs.appimage.org/user-guide/troubleshooting/fuse.html)
  (`libfuse2t64` on Ubuntu 24.04 and later).
- **Keyring**: Linear API keys (one per workspace) require a Secret Service
  keyring (GNOME Keyring or KWallet with Secret Service enabled). If the keyring
  is unavailable, the connection fails rather than storing the key elsewhere.
- **Notifications**: require a desktop notification service
  (`org.freedesktop.Notifications`).
- **NVIDIA on Wayland**: if the window stays blank or flickers, launch Soreno
  with `WEBKIT_DISABLE_DMABUF_RENDERER=1` (known WebKitGTK workaround).

## Local data

- **Windows**: `%APPDATA%\com.soreno.notes`
- **macOS**: `~/Library/Application Support/com.soreno.notes`
- **Linux**: `$XDG_DATA_HOME/com.soreno.notes` (default: `~/.local/share/com.soreno.notes`)

## Structure

- `src/components/`: React panels; `src/components/ui/`: reusable primitives,
  with colocated CSS and tests.
- `src/hooks/`: orchestration; `src/domain/`: pure rules; `src/data/`: Tauri
  calls; `src/settings/`, `src/theme/`, `src/notifications/`: app-wide providers.
- `src/i18n/locales/`: UI strings; every new string goes in both `en.ts` and
  `fr.ts`.
- `src-tauri/src/`: `lib.rs` wires up Tauri, `app_state.rs` initializes state,
  `commands/` adapts IPC; the other modules hold business logic and persistence.
- `src-tauri/crates/`: terminal grid emulator and `soreno-host`, the session
  host Soreno installs on SSH servers (embedded binaries in `src-tauri/host/bin/`).
- `scripts/`: WSL launchers, Windows portable build, release and their tests.
- `docs/`: changelogs (`docs/changelog/X.Y.Z.{en,fr}.md`) and README screenshots.

## Conventions

TypeScript ESM, two spaces; Rust, four spaces. PascalCase for components and
types, camelCase for TypeScript functions and variables, snake_case in Rust. CSS
and TypeScript tests (`*.test.ts`, `*.test.tsx`) live next to the code they
cover; Rust tests go in an adjacent `*_tests.rs` module.

## Checks

```sh
npm test               # Vitest
npm run build          # TypeScript + Vite
npm run format:check   # Prettier on src/
npm run test:scripts   # launchers (sh, Bash, Node; no real Windows) + release self-test
cd src-tauri && cargo test && cargo fmt --check
```

Pick according to scope (see [AGENTS.md](AGENTS.md#checks)).

After changing `src-tauri/crates/soreno-host`, rebuild its embedded binaries with
`npm run build:host` from any host, with the tools CI pins: Rust 1.98.1, Zig
0.14.1 and cargo-zigbuild 0.24.1 (macOS targets). Commit them with the change;
CI checks that they match the sources.
