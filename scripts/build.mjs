// Bundles the extension into dist/, ready for "Load unpacked" in chrome://extensions.
// Usage: node scripts/build.mjs [--watch]. scripts/dev.mjs imports build() instead.
import { watch as watchFiles } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
export const dist = join(root, "dist");
/** What the site domain serves on every subdomain: a bootstrap page and the sites' service worker. */
export const siteDomainDist = join(root, "dist-site-domain");
const siteDomainDir = join(root, "site-domain");
const staticDir = join(root, "static");
const sdkDist = join(root, "node_modules", "@withautonomi", "ant-browser-sdk", "dist");
/** Editors write a file in several steps; wait for them to finish. */
const STATIC_SETTLE_MS = 100;

const common = {
  bundle: true,
  target: "chrome148",
  sourcemap: "linked",
  logLevel: "info",
  legalComments: "linked",
};

/** Extension pages and the service worker are ES modules; content scripts cannot be. */
const builds = [
  { ...common, entryPoints: { background: "src/background/main.ts" }, format: "esm" },
  { ...common, entryPoints: { offscreen: "src/offscreen/main.ts" }, format: "esm" },
  { ...common, entryPoints: { viewer: "src/viewer/main.ts" }, format: "esm" },
  { ...common, entryPoints: { popup: "src/popup/main.ts" }, format: "esm" },
  { ...common, entryPoints: { player: "src/player/main.ts" }, format: "esm" },
  { ...common, entryPoints: { content: "src/content/main.ts" }, format: "iife" },
]
  .map((options) => ({ ...options, outdir: dist }))
  // Not part of the extension: the site domain serves it as /sw.js.
  .concat([{ ...common, entryPoints: { sw: "src/site-worker/main.ts" }, format: "iife", outdir: siteDomainDist }])
  .map((options) => ({ ...options, absWorkingDir: root }));

/**
 * Build once, or with `watch` keep rebuilding. `onBuild` is called after each
 * rebuild in watch mode with `{ ok, changed }`, where `changed` names the
 * bundle or `static` that was rebuilt. Resolves to a function that stops
 * watching.
 */
export async function build({ watch = false, release = false, onBuild } = {}) {
  await rm(dist, { recursive: true, force: true });
  await mkdir(join(dist, "wasm"), { recursive: true });
  await rm(siteDomainDist, { recursive: true, force: true });
  await cp(siteDomainDir, siteDomainDist, { recursive: true });

  await copyStatic();

  // The SDK loads its WASM by URL; the offscreen host passes this location explicitly.
  await cp(join(sdkDist, "wasm", "ant_core_bg.wasm"), join(dist, "wasm", "ant_core_bg.wasm"));
  for (const notice of ["THIRD-PARTY-NOTICES.txt", "RUST-STD-COPYRIGHT.html"]) {
    await cp(join(sdkDist, "wasm", notice), join(dist, "wasm", notice)).catch(() => undefined);
  }
  for (const license of ["LICENSE-MIT", "LICENSE-APACHE"]) await cp(join(root, license), join(dist, license));

  if (!watch) {
    await Promise.all(builds.map((options) => esbuild.build(release ? { ...options, sourcemap: false } : options)));
    return () => undefined;
  }

  // Watching starts with a full build; wait for it, and report only later ones.
  const firstBuilds = [];
  const contexts = await Promise.all(
    builds.map((options) => {
      const name = Object.keys(options.entryPoints)[0];
      let finishFirst;
      firstBuilds.push(new Promise((resolve) => (finishFirst = resolve)));
      const report = {
        name: "report-rebuild",
        setup(plugin) {
          plugin.onEnd((result) => {
            if (finishFirst) {
              finishFirst();
              finishFirst = undefined;
            } else {
              onBuild?.({ ok: result.errors.length === 0, changed: name });
            }
          });
        },
      };
      return esbuild.context({ ...options, plugins: [report] });
    }),
  );
  await Promise.all(contexts.map((context) => context.watch()));
  await Promise.all(firstBuilds);

  let pending;
  const staticWatcher = watchFiles(staticDir, { recursive: true }, () => {
    clearTimeout(pending);
    pending = setTimeout(() => {
      copyStatic().then(
        () => {
          console.log("[watch] static files copied");
          onBuild?.({ ok: true, changed: "static" });
        },
        (error) => {
          console.error(`[watch] copying static files failed: ${error.message}`);
          onBuild?.({ ok: false, changed: "static" });
        },
      );
    }, STATIC_SETTLE_MS);
  });

  return async () => {
    clearTimeout(pending);
    staticWatcher.close();
    await Promise.all(contexts.map((context) => context.dispose()));
  };
}

/** Copy static/ and stamp the package version into the manifest. */
async function copyStatic() {
  await cp(staticDir, dist, { recursive: true });
  const manifest = JSON.parse(await readFile(join(staticDir, "manifest.json"), "utf8"));
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  manifest.version = version;
  await writeFile(join(dist, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const watch = process.argv.includes("--watch");
  await build({ watch });
  if (watch) console.log("Watching for changes; reload the extension in chrome://extensions after each build, or use `npm run dev`.");
}
