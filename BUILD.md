# Reproduce the extension packages

Unpack the source ZIP and open a terminal in the folder containing `package.json`.
Use Linux with Node.js 22, npm, Info-ZIP `zip` and `unzip`. Allow npm to download
the dependencies pinned in `package-lock.json`. The builds run locally without
store credentials, a browser or an Autonomi connection.

```sh
npm ci
npm run package:firefox
npm run package
```

The Firefox package is `autonomi-<version>-firefox.zip` and the Chromium package
is `autonomi-<version>.zip`. Each command also leaves the corresponding unpacked
files in `dist-firefox/` or `dist/`. Compare extracted files, since ZIP timestamps,
entry order and Mozilla signature files can vary. The site domain uses a separate
build in `dist-site-domain/` that stays outside both packages.

`scripts/build.mjs` uses esbuild to bundle the TypeScript entry points, applies
browser-specific settings to `static/manifest.json` and copies static assets.
`scripts/package.mjs` builds without source maps, then checks the archive's
manifest and version. Firefox uses the existing add-on ID `autonomi@webex`.

## WebAssembly

The build copies `ant_core_bg.wasm` unchanged from the locked npm dependency
`@withautonomi/ant-browser-sdk`. The SDK includes the source revision, Rust
toolchain, build features and SHA-256 digest in its `dist/wasm/source.json`.
To verify the installed SDK against the Firefox build, run

```sh
sdk=node_modules/@withautonomi/ant-browser-sdk
cat "$sdk/dist/wasm/source.json"
sha256sum dist-firefox/wasm/ant_core_bg.wasm
cmp "$sdk/dist/wasm/ant_core_bg.wasm" dist-firefox/wasm/ant_core_bg.wasm
```

The SDK's [maintainer instructions](https://github.com/WithAutonomi/ant-browser-sdk#maintainer-workflow)
describe how to rebuild the Rust client independently. To inspect the exact
sources for this installation, read the SDK version and client revision before
leaving the extension directory.

```sh
sdk_version=$(node -p "require('./$sdk/package.json').version")
client_revision=$(node -p "require('./$sdk/dist/wasm/source.json').revision")
git clone --branch "v$sdk_version" https://github.com/WithAutonomi/ant-browser-sdk.git
cd ant-browser-sdk
```

With the Rust and wasm-pack versions recorded in `source.json`, Python 3.11+
and the `wasm32-unknown-unknown` target installed, run
`ANT_CLIENT_REF="$client_revision" npm run sync:wasm`. The SDK fetches the
specified [Rust client](https://github.com/WithAutonomi/ant-client) revision and
builds the `ant-core` crate with the `browser-wasm` feature and default features
disabled.
