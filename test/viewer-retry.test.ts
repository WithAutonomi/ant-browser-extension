import { afterEach, expect, it, vi } from "vitest";
import type { BackgroundRequest } from "../src/shared/protocol.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  { next: "", duringReply: false },
  { next: "custom-b", duringReply: false },
  { next: "custom-a", duringReply: false },
  { next: "custom-a", duringReply: true },
])("scopes viewer retries to the original bootstrap ($next, switch during reply: $duringReply)", async ({ next, duringReply }) => {
  vi.useFakeTimers();
  const link = "ant://" + "a".repeat(64);
  const lookups: string[] = [];
  let bootstrapMultiaddr = "custom-a";
  let connected = false;
  const replace = vi.fn();
  const document = {
    body: { dataset: {} }, visibilityState: "visible", addEventListener: vi.fn(),
    getElementById: () => ({ dataset: {} }),
  };
  vi.stubGlobal("document", document);
  vi.stubGlobal("location", { hash: "#" + link, replace });
  vi.stubGlobal("window", { addEventListener: vi.fn() });
  vi.stubGlobal("chrome", {
    storage: { local: { get: async () => ({ settings: { bootstrapMultiaddr } }) } },
    runtime: {
      getManifest: () => ({ version: "test" }),
      async sendMessage({ request }: { request: BackgroundRequest }) {
        if (request.type === "status") {
          return { ok: true, value: { network: bootstrapMultiaddr ? "custom" : "mainnet", state: connected ? "connected" : "failed" } };
        }
        if (request.type !== "describe") throw new Error("Unexpected request");
        lookups.push(bootstrapMultiaddr);
        if (connected && duringReply) bootstrapMultiaddr = "custom-b";
        return connected
          ? { ok: true, value: { kind: "file" } }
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
