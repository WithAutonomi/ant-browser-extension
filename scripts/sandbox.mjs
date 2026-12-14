// The published examples/website fixture, served through the production sandbox.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dist } from "./build.mjs";
import { launchWithExtension } from "./chrome.mjs";

const address = "37bcaf4349add955c246a9100427b9e0c8040829480b2d23ca4e8d3b649df86a";
const host = "g66k6q2jvxmvlqsgveiaij5z4deaicbjjafs2i6kj2gtwze57bva.autonomi-sandbox.com";
const profile = await mkdtemp(join(tmpdir(), "ant-sandbox-"));
try {
  const { context, origin } = await launchWithExtension(profile, dist, { headless: process.env.HEADED !== "1" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(Number(process.env.ANT_E2E_TIMEOUT_MS ?? 180_000));
    await page.goto(`${origin}/viewer.html#ant://${address}`, { waitUntil: "commit" });
    await page.waitForSelector(".script-demo[data-scripts=off]");
    assert.equal(page.url(), `${origin}/ant/${address}/`);
    const open = page.getByText("Open in sandbox", { exact: true });
    assert.equal(await open.getAttribute("href"), `https://${host}/`);
    const [facts] = await Promise.all([
      page.waitForResponse(`https://${host}/assets/facts.json`),
      open.click(),
    ]);
    assert.ok(facts.ok() && facts.fromServiceWorker());
    await page.waitForSelector(".script-demo[data-scripts=on]");
    assert.equal(await page.textContent("#script-address"), host);
    assert.equal(await page.evaluate(() => globalThis.chrome?.runtime?.id), undefined);
    const [first, second] = await facts.json();
    await page.waitForFunction((text) => document.querySelector("#script-fact").textContent === text, first);
    await page.click("#script-next");
    assert.equal(await page.textContent("#script-fact"), second);
    console.log("PASS Static viewer, production sandbox, service worker file read and interactive script");
  } finally {
    await context.close();
  }
} finally {
  await rm(profile, { recursive: true, force: true });
}
