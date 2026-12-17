import { afterEach, expect, it, vi } from "vitest";
import type { BackgroundRequest } from "../src/shared/protocol.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  { next: "", duringReply: false, site: undefined },
  { next: "custom-b", duringReply: false, site: undefined },
  { next: "custom-a", duringReply: false, site: undefined },
  { next: "custom-a", duringReply: true, site: undefined },
  { next: "custom-a", duringReply: false, site: "entry" },
  { next: "custom-a", duringReply: true, site: "entry" },
  { next: "custom-a", duringReply: false, site: "files" },
  { next: "custom-a", duringReply: true, site: "files" },
])("scopes viewer retries to the original bootstrap ($next, switch during reply $duringReply, site $site)", async ({ next, duringReply, site }) => {
  vi.useFakeTimers();
  vi.stubGlobal("FIREFOX", !!site);
  const link = "ant://" + "a".repeat(64) + (site ? "/docs" : "");
  const lookups: string[] = [];
  let bootstrapMultiaddr = "custom-a";
  let connected = false;
  const replace = vi.fn();
  const document = {
    body: { dataset: {} }, visibilityState: "visible", addEventListener: vi.fn(),
    querySelector: () => ({}),
    getElementById: () => ({ dataset: {}, addEventListener: vi.fn() }),
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("location", { hash: "#" + link, replace });
  const tab = { addEventListener: vi.fn() };
  vi.stubGlobal("window", Object.assign(tab, { top: tab }));
  vi.stubGlobal("chrome", {
    storage: { local: { get: async () => ({ settings: { bootstrapMultiaddr, siteScripts: true, siteAutoOpen: true } }) } },
    runtime: {
      getManifest: () => ({ version: "test" }),
      async sendMessage({ request }: { request: BackgroundRequest }) {
        if (request.type === "status") {
          return { ok: true, value: { network: bootstrapMultiaddr ? "custom" : "mainnet", state: connected ? "connected" : "failed" } };
        }
        if (request.type !== "describe" && request.type !== "site") throw new Error("Unexpected request");
        lookups.push(request.expectedBootstrap!);
        if (connected && duringReply) bootstrapMultiaddr = "custom-b";
        return connected
          ? { ok: true, value: { kind: site ?? "file", entry: "docs/index.html" } }
          : { ok: false, error: { code: "CONNECTION_FAILED", message: "offline" } };
      },
    },
  });
  await import("../src/viewer/main.js");
  await vi.advanceTimersByTimeAsync(0);
  expect(lookups).toEqual(["custom-a"]);
  bootstrapMultiaddr = next;
  connected = true;
  await vi.advanceTimersByTimeAsync(6000);
  const same = next === "custom-a";
  expect(lookups).toEqual(same ? ["custom-a", "custom-a"] : ["custom-a"]);
  expect(replace).toHaveBeenCalledTimes(same && !duringReply ? 1 : 0);
});
