# QluePrint desktop app

The QluePrint app: a React 19 UI in `src/` and a Rust backend in `src-tauri/`, built with [Tauri 2](https://tauri.app). For what it does and how to install it, see the [repo README](../../README.md).

## Run it

You need [Node.js](https://nodejs.org), [pnpm](https://pnpm.io), [Rust](https://www.rust-lang.org/tools/install) and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```sh
pnpm install
pnpm tauri dev      # run it
pnpm tauri build    # make installers in src-tauri/target/release/bundle
```

## Recommended IDE setup

- [VS Code](https://code.visualstudio.com/) + [Tauri](https://marketplace.visualstudio.com/items?itemName=tauri-apps.tauri-vscode) + [rust-analyzer](https://marketplace.visualstudio.com/items?itemName=rust-lang.rust-analyzer)
