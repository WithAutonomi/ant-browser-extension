// Exercise Chromium's real update event with a minimal 0.2.2 installation.
// Use a temporary profile and the same unpacked path to keep the extension ID.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dist } from "./build.mjs";
import { launchWithExtension } from "./chrome.mjs";

const previous = {
  name: "Autonomi",
  version: "0.2.2",
  manifest_version: 3,
  permissions: ["storage", "downloads", "downloads.open", "alarms"],
  host_permissions: ["http://localhost/*", "http://127.0.0.1/*"],
  background: { service_worker: "stub.js" },
  content_scripts: [{ matches: ["<all_urls>"], js: ["stub.js"] }],
};

const temp = await mkdtemp(join(tmpdir(), "ant-upgrade-"));
const extension = join(temp, "extension");
try {
  await mkdir(extension);
  await writeFile(join(extension, "manifest.json"), JSON.stringify(previous));
  await writeFile(join(extension, "stub.js"), "// Upgrade fixture");
  const { context, origin, reload } = await launchWithExtension(join(temp, "profile"), extension, { headless: true });
  try {
    await context.serviceWorkers()[0].evaluate(() =>
      chrome.storage.local.set({ settings: { autoFetchInline: false, daemonUrl: "http://localhost:8082" } }),
    );
    await cp(dist, extension, { recursive: true });
    await reload();
    const page = await context.newPage();
    await page.goto(`${origin}/popup.html`);
    await page.waitForSelector("#daemon-notice");
    await page.waitForSelector("#stay-connected:checked");
    assert.equal(await page.isChecked("#page-resources"), false);
    await page.click("#dismiss-notice");
    await page.waitForFunction(async () => !(await chrome.storage.local.get("showDaemonNotice")).showDaemonNotice);
    await page.reload();
    await page.waitForSelector("#stay-connected:checked");
    assert.equal(await page.isVisible("#daemon-notice"), false);
    assert.equal(await page.isChecked("#page-resources"), false);
    console.log("Upgrade from 0.2.2 preserved disabled inline loading and dismissed the notice.");
  } finally {
    await context.close();
  }
} finally {
  await rm(temp, { recursive: true, force: true });
}
