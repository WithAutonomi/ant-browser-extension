// The published examples/website fixture, with either the deployed worker or --local-worker.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dist, siteDomainDist } from "./build.mjs";
import { serveDirectory } from "./serve.mjs";
import { launchWithExtension } from "./chrome.mjs";

const address = "37bcaf4349add955c246a9100427b9e0c8040829480b2d23ca4e8d3b649df86a";
const label = "g66k6q2jvxmvlqsgveiaij5z4deaicbjjafs2i6kj2gtwze57bva";
const profile = await mkdtemp(join(tmpdir(), "ant-sandbox-"));
let server;
try {
  if (process.argv.includes("--local-worker")) server = await serveDirectory(siteDomainDist, 0);
  const domain = server ? `localhost:${new URL(server.url).port}` : "autonomi-sandbox.com";
  const host = `${label}.${domain}`;
  const sandbox = `${server ? "http" : "https"}://${host}`;
  const { context, origin } = await launchWithExtension(profile, dist, { headless: process.env.HEADED !== "1" });
  try {
    if (server) {
      const worker = context.serviceWorkers().find((w) => w.url().startsWith(origin));
      await worker.evaluate((siteDomain) => chrome.storage.local.set({ settings: { siteDomain } }), domain);
    }
    const page = await context.newPage();
    page.setDefaultTimeout(Number(process.env.ANT_E2E_TIMEOUT_MS ?? 180_000));
    await page.goto(`${origin}/viewer.html#ant://${address}`, { waitUntil: "commit" });
    await page.waitForSelector(".script-demo[data-scripts=off]");
    assert.equal(page.url(), `${origin}/ant/${address}/`);
    const open = page.getByText("Open in sandbox", { exact: true });
    assert.equal(await open.getAttribute("href"), `${sandbox}/`);
    const [style, facts] = await Promise.all([
      page.waitForResponse(`${sandbox}/assets/site.css`),
      page.waitForResponse(`${sandbox}/assets/facts.json`),
      open.click(),
    ]);
    for (const response of [style, facts]) {
      assert.ok(response.ok() && response.fromServiceWorker(), `${response.url()} returned ${response.status()}`);
    }
    await page.waitForFunction(() => document.querySelector('link[rel="stylesheet"]')?.sheet != null);
    await page.waitForSelector(".script-demo[data-scripts=on]");
    assert.equal(await page.textContent("#script-address"), host);
    assert.equal(await page.evaluate(() => globalThis.chrome?.runtime?.id), undefined);
    const [first, second] = await facts.json();
    await page.waitForFunction((text) => document.querySelector("#script-fact").textContent === text, first);
    await page.click("#script-next");
    assert.equal(await page.textContent("#script-fact"), second);
    console.log(`PASS Static viewer, ${domain} sandbox, stylesheet and interactive script`);
  } finally {
    await context.close();
  }
} finally {
  server?.close();
  await rm(profile, { recursive: true, force: true });
}
