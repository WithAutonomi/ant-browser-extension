import { afterEach, expect, it, vi } from "vitest";
import { startSiteRelay } from "../src/content/site-relay.js";
import { DEFAULT_SETTINGS } from "../src/shared/settings.js";
import { siteOrigin, type SiteRelayAnswer } from "../src/shared/site-domain.js";

afterEach(() => vi.unstubAllGlobals());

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
