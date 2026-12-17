// End-to-end check of the built extension in a real Chromium against a live
// network. Usage: npm run e2e
// (env: ANT_E2E_ADDRESS, ANT_E2E_IMAGE, CHROME_PATH, ANT_E2E_TIMEOUT_MS, HEADED)
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchWithExtension } from "./chrome.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const extensionPath = join(root, "dist");
const address = process.env.ANT_E2E_ADDRESS ?? "134e4537ad1b2e29f0dc48f8e025a560989e91055ebf1c66bca2208ca8bba889";
const timeout = Number(process.env.ANT_E2E_TIMEOUT_MS ?? 5 * 60_000);
const link = `ant://${address}`;
/** A small public image for the page-resource check: Lucky the dog, a 782x1600 JPEG. */
const imageAddress = process.env.ANT_E2E_IMAGE ?? "711c7e20006ff3e0ac6c1f3063286a0c1a3e4c409642e8c526173fa60bb7078a";
const imageLink = `ant://${imageAddress}`;
const results = [];

const profile = await mkdtemp(join(tmpdir(), "ant-e2e-"));
const { context, origin } = await launchWithExtension(profile, extensionPath, {
  headless: process.env.HEADED !== "1",
});
const server = await serveTestPages();
const started = Date.now();

try {
  log(`Extension ${origin} in ${await context.browser()?.version?.() ?? "Chromium"}`);

  const rawPath = `/ant/${address}`;

  // 1. A link opens as the file itself, in the browser's own viewer or player.
  const file = await context.newPage();
  await step("a link opens as the file itself", async () => {
    await file.goto(`${origin}/viewer.html#${link}`, { waitUntil: "commit" });
    await file.waitForURL(`${origin}${rawPath}`, { timeout, waitUntil: "commit" });
    await file.waitForFunction(() => document.contentType !== "text/html" || document.querySelector("video, img, embed, pre"), null, { timeout });
    return [true, `${file.url()} as ${await file.evaluate(() => document.contentType)}`];
  });

  // 2. The service worker answers byte ranges from the network.
  const extensionPage = await context.newPage();
  await extensionPage.goto(`${origin}/viewer.html`);
  await step("file URLs serve byte ranges", async () => {
    const range = await extensionPage.evaluate(async (path) => {
      const head = await fetch(path, { method: "HEAD" });
      const response = await fetch(path, { headers: { Range: "bytes=100-1123" } });
      const body = new Uint8Array(await response.arrayBuffer());
      return {
        status: response.status,
        length: body.byteLength,
        contentRange: response.headers.get("content-range"),
        size: Number(head.headers.get("content-length")),
      };
    }, rawPath);
    const ok = range.status === 206 && range.length === 1024 && range.contentRange === `bytes 100-1123/${range.size}`;
    return [ok, JSON.stringify(range)];
  });

  // 2b. A video opened directly streams in the browser's player, and seeks without downloading the file.
  await step("video plays and seeks in the browser's player", async () => {
    if (!(await file.$("video"))) return [true, "skipped: not a video"];
    return file.$eval(
      "video",
      (video, waitMs) =>
        new Promise((resolve) => {
          const started = performance.now();
          const done = (ok, detail) => resolve([ok, `${detail} after ${((performance.now() - started) / 1000).toFixed(1)} s`]);
          const timer = setTimeout(() => done(false, `timed out at readyState ${video.readyState}`), waitMs);
          video.addEventListener("error", () => done(false, `media error ${video.error?.code}: ${video.error?.message}`));
          const seek = () => {
            const target = video.duration / 2;
            video.addEventListener(
              "seeked",
              () => {
                const decoded = () => {
                  clearTimeout(timer);
                  done(true, `duration ${video.duration.toFixed(0)} s, ${video.videoWidth}x${video.videoHeight}, decoded at ${video.currentTime.toFixed(0)} s`);
                };
                if (video.readyState >= 3) decoded();
                else video.addEventListener("canplay", decoded, { once: true });
              },
              { once: true },
            );
            video.currentTime = target;
          };
          if (video.readyState >= 1) seek();
          else video.addEventListener("loadedmetadata", seek, { once: true });
        }),
      timeout,
    );
  });

  // 2c. Download links go to the browser's download manager.
  await step("download links save the file", async () => {
    const page = await context.newPage();
    const [download] = await Promise.all([
      page.waitForEvent("download", { timeout }),
      page.goto(`${origin}/ant/${imageAddress}?download=1`).catch(() => undefined),
    ]);
    const path = await download.path();
    const { size } = await stat(path);
    return [size > 0 && !(await download.failure()), `${download.suggestedFilename()}, ${size} bytes`];
  });

  // 3. Typing ant:// in the address bar becomes a search, which is redirected to the file.
  await step("address-bar search opens the file", async () => {
    const search = await context.newPage();
    await search.goto(`https://www.google.com/search?q=${encodeURIComponent(link)}&ie=UTF-8`, { waitUntil: "commit" }).catch(() => undefined);
    await search.waitForURL(/\/ant\//u, { timeout: 10_000, waitUntil: "commit" }).catch(() => undefined);
    return [search.url() === `${origin}${rawPath}`, search.url()];
  });

  // 4. A link that carries a manifest of several files lists them in the viewer, without network access.
  await step("a manifest in a link lists its files", async () => {
    const manifestLink = await createManifestLink();
    const manifest = await context.newPage();
    await manifest.goto(`${origin}/ant/${encodeURIComponent(manifestLink.slice("ant://".length))}`);
    await manifest.waitForSelector("body[data-state=manifest], body[data-state=error]", { timeout: 30_000 });
    const entries = await manifest.$$eval("#entry-list .file-link", (anchors) => anchors.map((anchor) => anchor.textContent.trim()));
    return [entries.length === 2, entries.join(", ") || (await manifest.textContent("#error-message"))];
  });

  // 5. Pages load ant:// resources and open ant:// links as files.
  const page = await context.newPage();
  await step("page image loads from the network", async () => {
    await page.goto(`${server.url}/embed`);
    await page.waitForSelector("#image[data-ant-state=loaded], #image[data-ant-state=error]", { timeout });
    const image = await page.$eval("#image", (element) => ({
      state: element.getAttribute("data-ant-state"),
      error: element.getAttribute("data-ant-error"),
      size: `${element.naturalWidth}x${element.naturalHeight}`,
      src: element.getAttribute("src"),
    }));
    if (image.state !== "loaded") return [false, image.error];
    // Wait for decoding, which follows the src change.
    const decoded = await page.$eval("#image", (element) => element.decode().then(() => `${element.naturalWidth}x${element.naturalHeight}`, () => "0x0"));
    return [image.src?.startsWith("blob:") === true && decoded !== "0x0", `decoded ${decoded}`];
  });
  await step("legacy inline images and sandboxed embeds load", async () => {
    await page.waitForSelector("#legacy[data-ant-state=loaded]", { timeout });
    await page.waitForSelector("#legacy-embed iframe[sandbox=''][data-ant-state=loaded]", { timeout });
    await page.$eval("#legacy", (image) => image.decode());
    return [true, "autonomi:// data attributes"];
  });
  await step("page resource is replaced with its content", async () => {
    await page.waitForSelector("#resource[data-ant-state=loaded], #resource[data-ant-state=error]", { timeout });
    const embed = await page.$eval("#resource", (element) => ({
      state: element.getAttribute("data-ant-state"),
      src: element.getAttribute("src"),
      error: element.getAttribute("data-ant-error"),
    }));
    if (embed.state === "loaded") return [embed.src?.startsWith("blob:") === true, embed.src];
    // A file above the page-resource limit is refused by design.
    return [embed.error?.includes("page-resource limit") === true, embed.error];
  });
  await step("page video streams in the player frame", async () => {
    await page.waitForSelector("iframe[data-ant-player][data-ant-state=loaded], iframe[data-ant-player][data-ant-state=error]", { timeout });
    const frameElement = await page.$("iframe[data-ant-player]");
    const state = await frameElement.getAttribute("data-ant-state");
    if (state !== "loaded") return [false, await frameElement.getAttribute("data-ant-error")];
    const frame = await frameElement.contentFrame();
    return frame.$eval(
      "video",
      (video, waitMs) =>
        new Promise((resolve) => {
          const started = performance.now();
          const done = (ok, detail) => resolve([ok, `${detail} after ${((performance.now() - started) / 1000).toFixed(1)} s`]);
          const timer = setTimeout(() => done(false, `timed out at readyState ${video.readyState}`), waitMs);
          video.addEventListener("seeked", () => {
            const decoded = () => {
              clearTimeout(timer);
              done(true, `${video.videoWidth}x${video.videoHeight}, seeked to ${video.currentTime.toFixed(0)} of ${video.duration.toFixed(0)} s`);
            };
            if (video.readyState >= 3) decoded();
            else video.addEventListener("canplay", decoded, { once: true });
          }, { once: true });
          video.currentTime = video.duration / 2;
        }),
      timeout,
    );
  });
  await step("legacy links still download files", async () => {
    const legacy = await context.newPage();
    await legacy.goto(server.url + "/download");
    const [download] = await Promise.all([
      legacy.waitForEvent("download", { timeout }),
      legacy.click("#legacy-link"),
    ]);
    const { size } = await stat(await download.path());
    await legacy.close();
    await page.bringToFront();
    return [size > 0, download.suggestedFilename()];
  });
  await step("clicking an ant:// link opens the file", async () => {
    await page.click("#link");
    await page.waitForURL(/\/ant\//u, { timeout: 10_000, waitUntil: "commit" }).catch(() => undefined);
    return [page.url() === `${origin}${rawPath}`, page.url()];
  });
} finally {
  await context.close();
  server.close();
  await rm(profile, { recursive: true, force: true });
}

const failed = results.filter((result) => !result.ok);
log(`${results.length - failed.length}/${results.length} checks passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
process.exitCode = failed.length > 0 ? 1 : 0;

async function step(name, run) {
  try {
    const [ok, detail] = await run();
    check(name, ok, detail);
  } catch (error) {
    check(name, false, error instanceof Error ? error.message.split("\n")[0] : String(error));
  }
}

function check(name, ok, detail) {
  results.push({ name, ok });
  log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function log(message) {
  console.log(`[${((Date.now() - (started ?? Date.now())) / 1000).toFixed(1).padStart(6)} s] ${message}`);
}

async function serveTestPages() {
  const pages = {
    "/download": `<a id="legacy-link" href="autonomi://${imageAddress}&name=photo">Download</a>`,
    "/embed": `<!doctype html><title>embed</title>
      <img id="legacy" data-ant-src="autonomi://${imageAddress}?name=photo">
      <div id="legacy-embed" data-ant-embed="autonomi://${imageAddress}"></div>
      <img id="image" src="${imageLink}" alt="Small Autonomi image">
      <img id="resource" src="${link}" alt="Autonomi file">
      <video id="video" controls preload="metadata" src="${link}"></video>
      <p><a id="link" href="${link}">Open in viewer</a></p>`,
  };
  const httpServer = createServer((request, response) => {
    const body = pages[request.url ?? ""];
    response.writeHead(body ? 200 : 404, { "Content-Type": "text/html; charset=utf-8" });
    response.end(body ?? "not found");
  });
  await new Promise((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${httpServer.address().port}`, close: () => httpServer.close() };
}

async function createManifestLink() {
  const sdk = await import("@withautonomi/ant-browser-sdk");
  const wasm = await readFile(join(root, "node_modules/@withautonomi/ant-browser-sdk/dist/wasm/ant_core_bg.wasm"));
  const created = await sdk.createManifest(
    {
      name: "e2e",
      entries: [
        { kind: "public", address, path: "first.bin" },
        { kind: "public", address, path: "second.bin" },
      ],
    },
    { wasm },
  );
  // The SDK writes `ant://manifest/<base64url>`; the extension opens the manifest as `ant://<base64url>`.
  return created.link.replace("ant://manifest/", "ant://");
}
