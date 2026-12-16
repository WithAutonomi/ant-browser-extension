// Usage: node scripts/build.mjs [--firefox] [--watch]. scripts/dev.mjs imports build() instead.
import { watch as watchFiles } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";
import { firefoxId, releaseVersion } from "./store/release.mjs";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const chromiumDist = join(root, "dist");
export { chromiumDist as dist };
export const firefoxDist = join(root, "dist-firefox");
const firefoxVersion = 142;
/** What the site domain serves on every subdomain: a bootstrap page and the sites' service worker. */
export const siteDomainDist = join(root, "dist-site-domain");
const siteDomainDir = join(root, "site-domain");
const staticDir = join(root, "static");
const sdkDist = join(root, "node_modules", "@withautonomi", "ant-browser-sdk", "dist");
/** Editors write a file in several steps; wait for them to finish. */
const STATIC_SETTLE_MS = 100;

const common = {
  bundle: true,
  absWorkingDir: root,
  sourcemap: "linked",
  logLevel: "info",
  legalComments: "linked",
};

function bundles(firefox, outdir) {
  const options = {
    ...common,
    outdir,
    target: firefox ? `firefox${firefoxVersion}` : "chrome148",
    // The browser namespace provides promise-based APIs in Firefox.
    define: firefox ? { FIREFOX: "true", chrome: "browser", "chrome.action": "browser.browserAction" } : { FIREFOX: "false" },
  };
  const pages = {
    background: firefox ? "src/firefox/background.ts" : "src/background/main.ts",
    viewer: "src/viewer/main.ts",
    popup: "src/popup/main.ts",
    ...(!firefox && { offscreen: "src/offscreen/main.ts", player: "src/player/main.ts" }),
  };
  return [
    ...Object.entries(pages).map(([name, path]) => ({ ...options, entryPoints: { [name]: path }, format: "esm" })),
    { ...options, entryPoints: { content: "src/content/main.ts" }, format: "iife" },
    // The site domain serves the same /sw.js for both browsers.
    { ...common, target: ["chrome148", `firefox${firefoxVersion}`], entryPoints: { sw: "src/site-worker/main.ts" }, format: "iife", outdir: siteDomainDist },
  ];
}

/**
 * Build once, or with `watch` keep rebuilding. `onBuild` is called after each
 * rebuild in watch mode with `{ ok, changed }`, where `changed` names the
 * bundle or `static` that was rebuilt. Resolves to a function that stops
 * watching.
 */
export async function build({ watch = false, release = false, firefox = false, onBuild } = {}) {
  const dist = firefox ? firefoxDist : chromiumDist;
  const builds = bundles(firefox, dist);
  await rm(dist, { recursive: true, force: true });
  await mkdir(join(dist, "wasm"), { recursive: true });
  await rm(siteDomainDist, { recursive: true, force: true });
  await cp(siteDomainDir, siteDomainDist, { recursive: true });

  await copyStatic(dist, firefox);

  // The shared network host loads the SDK's WASM from this location.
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
      copyStatic(dist, firefox).then(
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
async function copyStatic(dist, firefox) {
  const omitted = new Set(["manifest.json", ...(firefox ? ["offscreen.html", "player.html", "player.css"] : [])]);
  await cp(staticDir, dist, { recursive: true, filter: (path) => !omitted.has(relative(staticDir, path)) });
  const manifest = JSON.parse(await readFile(join(staticDir, "manifest.json"), "utf8"));
  const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  manifest.version = releaseVersion(version).manifestVersion;
  if (firefox) {
    // A persistent Firefox background page hosts the shared WebRTC client.
    manifest.manifest_version = 2;
    manifest.browser_specific_settings = {
      gecko: {
        id: firefoxId,
        strict_min_version: `${firefoxVersion}.0`,
        data_collection_permissions: { required: ["browsingActivity"] },
      },
    };
    manifest.background = { scripts: ["background.js"], type: "module", persistent: true };
    manifest.browser_action = manifest.action;
    manifest.permissions = [...manifest.permissions.filter((name) => name !== "offscreen"), ...manifest.host_permissions];
    manifest.content_security_policy = manifest.content_security_policy.extension_pages;
    manifest.web_accessible_resources = ["viewer.html"];
    delete manifest.action;
    delete manifest.host_permissions;
    delete manifest.minimum_chrome_version;
    delete manifest.message_serialization;
  }
  await writeFile(join(dist, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const watch = process.argv.includes("--watch");
  const firefox = process.argv.includes("--firefox");
  await build({ watch, firefox });
  if (watch) console.log(`Watching for changes. Reload the extension in ${firefox ? "about:debugging" : "chrome://extensions"} after each build.`);
}
