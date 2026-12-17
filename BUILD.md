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

You can also run `npm run clean && npm run build:all` to recreate both release
directories without ZIP files. The package workflow compares these outputs
with the extracted packages. The two builds run in sequence because they
both generate the site domain files.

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
After building both packages, check the installed SDK and the WASM inside
each ZIP against that digest.

```sh
set -eu
wasm="$PWD/node_modules/@withautonomi/ant-browser-sdk/dist/wasm"
version=$(node -p "require('./package.json').version")
digest=$(node -p "require(process.argv[1]).wasmSha256" "$wasm/source.json")
echo "$digest  $wasm/ant_core_bg.wasm" | sha256sum -c -
for archive in "autonomi-$version.zip" "autonomi-$version-firefox.zip"; do
  echo "Checking $archive"
  unzip -p "$archive" wasm/ant_core_bg.wasm | cmp "$wasm/ant_core_bg.wasm" -
done
```

Release builds check the SHA-256 values for the WASM and both licence files
against the SDK metadata and require a clean Rust source revision.

### Optional Rust source build

Use a shell with Git, rustup and a native build toolchain. Start in the
extension directory after `npm ci`. The installed SDK records the Rust client
repository, revision, tool versions and Cargo features. SDK 0.2.0 requires
both `browser-wasm` and `browser-staged-records`.

This builds the same source with the recorded tool versions. Rust can
embed absolute paths to dependencies in diagnostic strings, so a different
Cargo directory can change the binary digest. Use the checks above to
verify the exact bytes shipped in the extension.

```sh
set -eu
wasm="$PWD/node_modules/@withautonomi/ant-browser-sdk/dist/wasm"
metadata() { node -p "require(process.argv[1])[process.argv[2]]" "$wasm/source.json" "$1"; }
repository=$(metadata repository)
revision=$(metadata revision)
features=$(node -p "require(process.argv[1]).features.join(',')" "$wasm/source.json")
export RUSTUP_TOOLCHAIN=$(metadata rustc | cut -d' ' -f2)
pack_version=$(metadata wasmPack | cut -d' ' -f2)
rustup toolchain install "$RUSTUP_TOOLCHAIN" --profile minimal --target wasm32-unknown-unknown
cargo install wasm-pack --version "=$pack_version" --locked
work=$(mktemp -d)
git init -q "$work/ant-client"
cd "$work/ant-client"
git fetch --depth 1 --no-tags "$repository.git" "$revision"
git checkout -q --detach FETCH_HEAD
echo "$(metadata cargoLockSha256)  Cargo.lock" | sha256sum -c -
wasm-pack build --target web --out-dir "$work/rebuilt" --release ant-core \
  --no-default-features --features "$features" --locked
sha256sum "$work/rebuilt/ant_core_bg.wasm" "$wasm/ant_core_bg.wasm"
```

The [SDK maintainer workflow](https://github.com/WithAutonomi/ant-browser-sdk/tree/v0.2.0#maintainer-workflow)
also regenerates the third-party notices. Run `ANT_CLIENT_REF="$revision" npm run sync:wasm`
in a checkout of the matching SDK tag with Python 3.11+ and the Rust
documentation component installed. Notice generation uses the GitHub API and
can hit its rate limit. The binary-only procedure above works independently.
