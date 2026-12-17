import { afterEach, expect, it, vi } from "vitest";
import { serveSiteRelay } from "../src/background/site-relay.js";
import { startSiteRelay } from "../src/content/site-relay.js";
import { STREAM_BLOCK_BYTES } from "../src/shared/constants.js";
import { DEFAULT_SETTINGS } from "../src/shared/settings.js";
import {
  siteOrigin,
  SITE_PORT_MESSAGE,
  SITE_RELAY_PORT,
  SITE_RELAY_VERSION,
  type SiteRelayAnswer,
  type SiteRelayRequest,
} from "../src/shared/site-domain.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([false, true])("skips sandbox probes for HEAD and keeps playback for GET and older workers (Firefox %s)", async (firefox) => {
  vi.stubGlobal("FIREFOX", firefox);
  const origin = siteOrigin({ host: "autonomi-sandbox.com", scheme: "https" }, "a".repeat(64));
  const listeners = new Map<string, (event: unknown) => void>();
  class Client {
    id = "sandbox";
    postMessage = vi.fn();
  }
  const page = new Client();
  vi.stubGlobal("Client", Client);
  vi.stubGlobal("self", {
    location: { origin },
    clients: { matchAll: async () => [page], get: async () => page },
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
  });
  await vi.importActual("../src/site-worker/main.js");

  // Wire the worker's page port straight to the background relay.
  let connect!: (port: unknown) => void;
  let relay!: (request: SiteRelayRequest) => void;
  vi.stubGlobal("chrome", {
    runtime: { onConnect: { addListener: (handler: typeof connect) => { connect = handler; } } },
    storage: { local: { get: async () => ({}) } },
  });
  const host = vi.fn<Parameters<typeof serveSiteRelay>[0]>();
  serveSiteRelay(host as Parameters<typeof serveSiteRelay>[0]);
  const port = {
    onmessage: undefined as ((event: { data: SiteRelayAnswer }) => void) | undefined,
    postMessage: (request: SiteRelayRequest) => relay(request),
  };
  connect({
    name: SITE_RELAY_PORT,
    sender: firefox ? { url: origin + "/page" } : { origin },
    onMessage: { addListener: (handler: typeof relay) => { relay = handler; } },
    postMessage: (data: SiteRelayAnswer) => port.onmessage!({ data }),
  });
  listeners.get("message")!({ source: page, data: { type: SITE_PORT_MESSAGE }, ports: [port] });
  const fetch = (method: string) => new Promise<Response>(respondWith => {
    listeners.get("fetch")!({ request: new Request(origin + "/clip.mp4", { method }), respondWith });
  });
  const entry = { kind: "entry", entry: "clip.mp4" } as const;
  const info = { networkId: "opened", name: "clip.mp4", size: 1, contentType: "video/mp4" };
  host.mockResolvedValueOnce(entry).mockResolvedValueOnce(info);
  const head = await fetch("HEAD");
  expect(head.status).toBe(200);
  expect(head.body).toBeNull();
  expect(host).toHaveBeenCalledTimes(2);
  expect(host).toHaveBeenLastCalledWith(expect.objectContaining({ type: "open", playback: false }));
  host.mockResolvedValueOnce(entry).mockResolvedValueOnce(info).mockResolvedValueOnce(Uint8Array.of(7));
  const get = await fetch("GET");
  expect(new Uint8Array(await get.arrayBuffer())).toEqual(Uint8Array.of(7));
  expect(host).toHaveBeenNthCalledWith(4, expect.objectContaining({ type: "open", playback: true }));
  // Every block of one sandbox response must carry the same site-scoped
  // binding. A worker deployed before this extension may omit it.
  host.mockResolvedValueOnce(entry).mockResolvedValueOnce({ ...info, size: STREAM_BLOCK_BYTES + 1 })
    .mockResolvedValueOnce(new Uint8Array(STREAM_BLOCK_BYTES)).mockResolvedValueOnce(Uint8Array.of(9));
  const large = await fetch("GET");
  expect((await large.arrayBuffer()).byteLength).toBe(STREAM_BLOCK_BYTES + 1);
  const blocks = host.mock.calls.slice(-2).map(([request]) => request);
  const token = blocks[0]?.type === "read" ? blocks[0].siteNetwork : undefined;
  expect(token).toMatch(/^[a-f0-9]{64}$/u);
  expect(token).not.toEqual(info.networkId);
  expect(blocks).toMatchObject([
    { type: "read", start: 0, siteNetwork: token },
    { type: "read", start: STREAM_BLOCK_BYTES, siteNetwork: token },
  ]);
  host.mockResolvedValueOnce(entry).mockResolvedValueOnce(info);
  await new Promise<void>(resolve => {
    port.onmessage = () => resolve();
    relay({ type: "open", id: 100, version: SITE_RELAY_VERSION, path: "clip.mp4" });
  });
  expect(host).toHaveBeenLastCalledWith(expect.objectContaining({ type: "open", playback: true }));
});

function mockPort() {
  let disconnect!: () => void;
  let reply!: (answer: SiteRelayAnswer) => void;
  return {
    onDisconnect: { addListener: (listener: typeof disconnect) => { disconnect = listener; } },
    onMessage: { addListener: (listener: typeof reply) => { reply = listener; } },
    postMessage: vi.fn(),
    disconnect: () => disconnect(),
    answer: (id: number) => reply({ id, ok: true, value: new Uint8Array([42]) }),
  };
}

it.each(["disconnect", "send error"])("reports every stranded request once on %s and accepts replies from a fresh port", (failure) => {
  const first = mockPort();
  const second = mockPort();
  const connect = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const postMessage = vi.fn();
  const port = { postMessage, onmessage: undefined as ((event: { data: { id: number } }) => void) | undefined };
  vi.stubGlobal("MessageChannel", class { port1 = port; port2 = {}; });
  vi.stubGlobal("chrome", { runtime: { connect } });
  vi.stubGlobal("location", { origin: siteOrigin({ host: "autonomi-sandbox.com", scheme: "https" }, "a".repeat(64)) });
  vi.stubGlobal("navigator", {
    serviceWorker: { controller: { postMessage: vi.fn() }, startMessages: vi.fn(), addEventListener: vi.fn() },
  });
  startSiteRelay(DEFAULT_SETTINGS);
  const send = (id: number) => port.onmessage!({ data: { id } });
  send(1);
  send(2);
  first.answer(1);
  if (failure === "send error") first.postMessage.mockImplementationOnce(() => { throw new Error("closed"); });
  send(3);
  first.disconnect();
  send(4);
  first.answer(4);
  first.disconnect();
  second.answer(4);
  second.answer(4);
  expect(connect).toHaveBeenCalledTimes(2);
  expect(postMessage.mock.calls.map(([reply]) => [reply.id, reply.ok, reply.disconnected])).toEqual([
    [1, true, undefined],
    [2, false, true],
    [3, false, true],
    [4, true, undefined],
  ]);
});
