// Run from the checkout with node scripts/sdk-ranges.mjs [parallel|serial].
// One fresh page and client at a time, without the extension. Repeat on a
// second connection to distinguish network-specific failures from browser ones.
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { chromium } from "playwright-core";
import { root } from "./build.mjs";
import { browserOptions } from "./chrome.mjs";
import { serveDirectory } from "./serve.mjs";

const address = process.env.ANT_E2E_ADDRESS ?? "134e4537ad1b2e29f0dc48f8e025a560989e91055ebf1c66bca2208ca8bba889";
const modes = process.argv[2] ? [process.argv[2]] : ["parallel", "serial"];
if (modes.some((mode) => !["parallel", "serial"].includes(mode))) throw new Error("Expected parallel or serial");
const folder = await mkdtemp(join(tmpdir(), "ant-sdk-"));
let server;
let browser;
try {
  await cp(join(root, "node_modules/@withautonomi/ant-browser-sdk/dist/wasm/ant_core_bg.wasm"), join(folder, "core.wasm"));
  await writeFile(join(folder, "index.html"), '<!doctype html><link rel="icon" href="data:,"><script type="module" src="client.js"></script>');
  await build({
    stdin: {
      contents: 'import { AutonomiClient } from "@withautonomi/ant-browser-sdk"; globalThis.Client = AutonomiClient;',
      resolveDir: root,
    },
    bundle: true,
    format: "esm",
    outfile: join(folder, "client.js"),
  });
  server = await serveDirectory(folder, 0);
  browser = await chromium.launch({ ...await browserOptions(), headless: true });
  for (const mode of modes) {
    const page = await browser.newPage();
    try {
      console.log(browser.version(), mode);
      page.on("console", (message) => {
        if (message.text().startsWith("probe ")) console.log(message.text().slice(6));
      });
      await page.goto(server.url);
      await page.evaluate(probe, { address, mode });
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  server?.close();
  await rm(folder, { recursive: true, force: true });
}

async function probe({ address, mode }) {
  // Connections include discovery and prefetch. Multiple connections can
  // belong to one peer. These counters do not identify record holders.
  const alive = new Set();
  const dialing = new Set();
  const connected = new Set();
  const stats = { created: 0, peakOpen: 0, peakDialing: 0, peakConnected: 0, received: 0 };
  const started = performance.now();
  function report(event, details = {}) {
    console.log("probe " + JSON.stringify({
      ms: Math.round(performance.now() - started), event, ...details,
      open: alive.size, dialing: dialing.size, connected: connected.size, ...stats,
    }));
  }
  globalThis.RTCPeerConnection = class extends RTCPeerConnection {
    constructor(...args) {
      super(...args);
      alive.add(this);
      dialing.add(this);
      stats.created++;
      stats.peakOpen = Math.max(stats.peakOpen, alive.size);
      stats.peakDialing = Math.max(stats.peakDialing, dialing.size);
      this.addEventListener("connectionstatechange", () => {
        if (["connected", "failed", "closed"].includes(this.connectionState)) dialing.delete(this);
        if (this.connectionState === "connected") connected.add(this);
        else connected.delete(this);
        stats.peakConnected = Math.max(stats.peakConnected, connected.size);
      });
    }
    close() {
      alive.delete(this);
      dialing.delete(this);
      connected.delete(this);
      super.close();
    }
    createDataChannel(...args) {
      const channel = super.createDataChannel(...args);
      channel.addEventListener("message", ({ data }) => { stats.received += data.byteLength ?? 0; });
      return channel;
    }
  };
  async function measure(event, run) {
    const start = performance.now();
    report(event + " start");
    try {
      const value = await run(AbortSignal.timeout(420_000));
      report(event + " complete", { duration: Math.round(performance.now() - start), bytes: value.size ?? value.byteLength });
      return value;
    } catch (error) {
      report(event + " failed", { code: error.code ?? error.name });
      throw new Error(event + " failed (" + (error.code ?? error.name) + ")");
    }
  }
  const timer = setInterval(() => report("sample"), 5000);
  let client;
  let reader;
  try {
    client = await measure("connect", (signal) => Client.connect({ wasm: location.origin + "/core.wasm", signal }));
    reader = await measure("open", (signal) => client.openFile(address, { signal }));
    const range = (name, start, length) => measure(name, (signal) => reader.read(start, length, { signal }));
    await range("sniff", 0, 4096);
    const head = () => range("head", 0, 1048576);
    const tail = () => range("tail", Math.max(0, reader.size - 65536), 65536);
    if (mode === "parallel") await Promise.all([head(), tail()]);
    else {
      await head();
      await tail();
    }
    await range("midpoint", Math.floor(reader.size / 2), 1048576);
  } finally {
    clearInterval(timer);
    reader?.close();
    client?.close();
  }
}
