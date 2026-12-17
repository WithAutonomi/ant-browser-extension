// Test the unpacked add-on in desktop Firefox via WebDriver BiDi (Node 22+).
// FIREFOX_PATH selects a stock Firefox binary. --live also reads a mainnet file.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { createManifest } from "@withautonomi/ant-browser-sdk";
import { firefoxDist } from "./build.mjs";

const executable = process.env.FIREFOX_PATH ?? (process.platform === "darwin" ? "/Applications/Firefox.app/Contents/MacOS/firefox" : "firefox");
const legacy = process.argv.includes("--legacy");
const live = process.argv.includes("--live");
const image = "ant://711c7e20006ff3e0ac6c1f3063286a0c1a3e4c409642e8c526173fa60bb7078a";
const wasm = await readFile(join(firefoxDist, "wasm/ant_core_bg.wasm"));
const { link } = await createManifest({
  name: "Photos",
  entries: ["one.jpg", "two photos.jpg"].map((path) => ({ kind: "public", path, address: image.slice("ant://".length) })),
}, { wasm });
const photos = link.replace("ant://manifest/", "ant://");
const profile = await mkdtemp(join(tmpdir(), "ant-firefox-"));
const server = createServer((request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(`<a href="${photos}">Photos</a>${live ? `<img src="${image}">` : ""}`);
});

try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/`;
  await writeFile(join(profile, "user.js"), [
    'user_pref("marionette.port", 0);',
    'user_pref("browser.shell.checkDefaultBrowser", false);',
    'user_pref("browser.download.folderList", 2);',
    `user_pref("browser.download.dir", ${JSON.stringify(profile)});`,
  ].join("\n"));
  const child = spawn(executable, ["-no-remote", "-headless", ...(legacy ? ["--marionette"] : []), "-profile", profile, "--remote-debugging-port=0", "about:blank"], {
    // Recent Firefox requires this opt-in to inspect the extension's own UI.
    // Scope it to the test process and its disposable profile.
    env: { ...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: "1" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const exited = new Promise((resolve) => child.once("close", resolve));
  try {
    const endpoint = await waitForEndpoint(child);
    const driver = legacy ? await installLegacy(profile) : undefined;
    const call = await connect(driver?.webSocketUrl ?? `${endpoint}/session`);
    const { capabilities } = driver ?? await call("session.new", { capabilities: {} });
    console.log(`Testing Firefox ${capabilities.browserVersion}`);
    const { contexts: [initial] } = await call("browsingContext.getTree");
    let context = initial.context;
    if (!legacy) await call("webExtension.install", { extensionData: { type: "path", path: firefoxDist } });
    const go = (url) => call("browsingContext.navigate", { context, url, wait: "complete" });
    async function evaluate(expression) {
      const result = await call("script.evaluate", { expression, target: { context }, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    }
    async function waitFor(expression, timeout = 10000) {
      const end = Date.now() + timeout;
      while (Date.now() < end) {
        try {
          if (await evaluate(expression)) return;
        } catch (error) {
          // A navigation can replace the document while a poll is in flight.
          if (!String(error).includes("Actor 'MessageHandlerFrame' destroyed")) throw error;
        }
        await sleep(100);
      }
      throw new Error(`Timed out waiting for ${expression} at ${await evaluate("location.href")}`);
    }

    let consent;
    if (Number.parseInt(capabilities.browserVersion, 10) < 140) {
      for (let i = 0; i < 100 && !consent; i++) {
        const { contexts } = await call("browsingContext.getTree");
        consent = contexts.find((tab) => tab.url.endsWith("/consent.html"));
        if (!consent) await sleep(100);
      }
      assert.ok(consent, "Missing Firefox network consent tab");
      context = consent.context;
      const connect = 'browser.runtime.sendMessage({target:"background",request:{type:"connect"}}).then(r => r.ok)';
      await waitFor('document.querySelector("#choices")?.hidden === false');
      assert.equal(await evaluate(connect), false);
      await evaluate('document.querySelector("#decline").click()');
      await waitFor('document.querySelector("#decision").textContent.includes("declined")');
      await go(new URL("popup.html", consent.url).href);
      await waitFor('document.querySelector("#network-access")?.textContent.includes("Off")');
      assert.equal(await evaluate(connect), false);
      await go(await evaluate('document.querySelector("#network-access").href'));
      await waitFor('document.querySelector("#choices")?.hidden === false');
      await evaluate('document.querySelector("#allow").click()');
      await waitFor('document.querySelector("#decision").textContent.includes("allowed")');
      await waitFor('browser.runtime.sendMessage({target:"background",request:{type:"status"}}).then(r => r.ok)');
      console.log("Firefox refused connections before consent and after decline, then enabled access.");
    }

    await go(base);
    if (live) await waitFor("document.querySelector('img')?.naturalWidth === 782", 120000);
    await evaluate("document.querySelector('a').click()");
    await waitFor('document.body?.dataset.state === "manifest"');
    assert.equal(await evaluate('document.querySelectorAll(".file-link").length'), 2);
    await evaluate('document.querySelector("#file-filter").value = "two"; document.querySelector("#file-filter").dispatchEvent(new Event("input"))');
    assert.equal(await evaluate('document.querySelectorAll(".file-link").length'), 1);
    const download = new URL(await evaluate('document.querySelector(".file-download").href'));
    assert.equal(download.protocol, "moz-extension:");
    assert.equal(download.pathname, "/viewer.html");
    assert.equal(download.searchParams.get("download"), "1");
    assert.equal(decodeURIComponent(download.hash), `#${photos}#two photos.jpg`);

    await evaluate('location.assign("popup.html")');
    await waitFor('document.querySelector("#stay-connected")?.checked');
    await evaluate('document.querySelector("#page-resources").click()');
    await waitFor('browser.storage.local.get("settings").then(({settings}) => settings?.pageResources === false)');
    await go(`${base}?q=${encodeURIComponent(photos)}`);
    await waitFor('document.body?.dataset.state === "manifest"');
    console.log("Firefox link click, manifest, filter, settings and search redirect passed.");

    if (live) {
      await evaluate('document.querySelector(".file-download").click()');
      await waitFor('document.body?.dataset.state === "file"', 120000);
      const filename = await evaluate('document.querySelector("#save-file").download');
      const path = join(profile, filename);
      const expected = await evaluate(`(async () => {
        const response = await fetch(document.querySelector("#save-file").href);
        const hash = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
        return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
      })()`);
      for (let i = 0; i < 100; i++) {
        const bytes = await readFile(path).catch(() => undefined);
        if (bytes && createHash("sha256").update(bytes).digest("hex") === expected) break;
        await sleep(100);
      }
      const bytes = await readFile(path);
      assert.equal(createHash("sha256").update(bytes).digest("hex"), expected);
      assert.equal(bytes.readUInt16BE(), 0xffd8);
      await go(`${base}?q=${encodeURIComponent(image)}`);
      await waitFor('document.querySelector("#preview img")?.naturalWidth === 782', 120000);
      console.log(`Firefox embedded image, ${bytes.length}-byte download and image preview passed.`);
    }
    if (process.argv.includes("--sandbox")) {
      // Only the home page of the published example runs the script demo.
      const website = "ant://37bcaf4349add955c246a9100427b9e0c8040829480b2d23ca4e8d3b649df86a";
      const frame = 'document.querySelector("#preview iframe")?.contentDocument';
      const staticHome = `${frame}?.querySelector(".script-demo")?.dataset.scripts === "off"`;
      await go(`${base}?q=${encodeURIComponent(website)}`);
      await waitFor(staticHome, 120000);
      // Firefox 128 reports naturalWidth 0 for an SVG with only a viewBox.
      await waitFor(`${frame}?.querySelector("img")?.decode().then(() => true, () => false)`, 120000);
      await waitFor(`${frame}?.querySelector("link[rel=stylesheet]")?.href.startsWith("blob:")`, 120000);
      await waitFor(`${frame}?.querySelector("iframe")?.src.startsWith("blob:")`, 120000);
      await waitFor(`${frame}?.querySelector("audio")?.readyState >= 1`, 120000);
      await evaluate(`${frame}.querySelector("a[href*=guide]").click()`);
      await waitFor(`${frame}?.querySelector("h1")?.textContent.includes("Publish")`, 120000);
      await evaluate(`${frame}.querySelector("a[aria-label=Home]").click()`);
      await waitFor(staticHome, 120000);
      await evaluate('document.querySelector("#open-sandbox").click()');
      await waitFor('document.querySelector(".script-demo")?.dataset.scripts === "on"', 120000);
      console.log("Firefox static assets, site navigation and script sandbox passed.");
    }
    if (consent) {
      await go(consent.url);
      await waitFor('document.querySelector("#choices")?.hidden === false');
      await evaluate('document.querySelector("#decline").click()');
      await waitFor('document.querySelector("#decision").textContent.includes("declined")');
      await waitFor('browser.runtime.sendMessage({target:"background",request:{type:"status"}}).then(r => r?.ok === false, () => false)');
      console.log("Firefox revoked network access.");
    }
    if (driver) await driver.end();
    else await call("session.end");
  } finally {
    child.kill();
    await exited;
  }
} finally {
  server.close();
  await rm(profile, { recursive: true, force: true });
}

// Commands run one at a time. Firefox chooses a free loopback port.
async function waitForEndpoint(child) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Firefox did not start WebDriver BiDi")), 20000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    createInterface({ input: child.stderr }).on("line", (line) => {
      const match = /WebDriver BiDi listening on (ws:\/\/127\.0\.0\.1:\d+)/u.exec(line);
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
}

async function connect(url) {
  const socket = new WebSocket(url);
  await once(socket, "open");
  let id = 0;
  return async (method, params = {}) => {
    socket.send(JSON.stringify({ id: ++id, method, params }));
    const [{ data }] = await once(socket, "message", { signal: AbortSignal.timeout(30000) });
    const result = JSON.parse(data);
    assert.equal(result.id, id);
    if (result.type === "error") throw new Error(`${method}: ${result.message}`);
    return result.result;
  };
}

// Firefox 128 predates BiDi webExtension.install. Start its WebDriver session
// with Marionette, install the temporary add-on, then use the same BiDi tests.
async function installLegacy(profile) {
  let port;
  for (let i = 0; i < 100 && !port; i++) {
    port = await readFile(join(profile, "MarionetteActivePort"), "utf8").catch(() => undefined);
    if (!port) await sleep(100);
  }
  assert.ok(port, "Marionette did not start");
  const socket = createConnection(Number(port), "127.0.0.1");
  socket.setTimeout(15000, () => socket.destroy(new Error("Marionette timed out")));
  const packets = readPackets(socket);
  await packets.next(); // handshake
  let id = 0;
  async function send(command, params = {}) {
    const packet = JSON.stringify([0, ++id, command, params]);
    socket.write(`${Buffer.byteLength(packet)}:${packet}`);
    const { value: [, , error, result] } = await packets.next();
    if (error) throw new Error(error.message);
    return result;
  }
  const { capabilities } = await send("WebDriver:NewSession", { webSocketUrl: true });
  const { value } = await send("Addon:Install", { path: firefoxDist, temporary: true });
  assert.equal(value, "autonomi@webex");
  socket.setTimeout(0);
  return {
    capabilities,
    webSocketUrl: capabilities.webSocketUrl,
    async end() {
      await send("WebDriver:DeleteSession");
      socket.end();
    },
  };
}

async function* readPackets(socket) {
  let bytes = Buffer.alloc(0);
  for await (const chunk of socket) {
    bytes = Buffer.concat([bytes, chunk]);
    while (bytes.includes(":")) {
      const prefix = bytes.indexOf(":");
      const end = prefix + 1 + Number(bytes.subarray(0, prefix));
      if (bytes.length < end) break;
      yield JSON.parse(bytes.subarray(prefix + 1, end));
      bytes = bytes.subarray(end);
    }
  }
}
