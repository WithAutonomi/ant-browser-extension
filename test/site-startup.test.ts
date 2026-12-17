import { afterEach, expect, it, vi } from "vitest";
import { SITE_PORT_MESSAGE, SITE_PORT_NEEDED_MESSAGE, type SiteRelayAnswer, type SiteRelayRequest } from "../src/shared/site-domain.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function startWorker() {
  vi.useFakeTimers();
  class Client {
    id = "new-page";
    postMessage = vi.fn();
  }
  const page = new Client();
  const origin = "https://example.autonomi-sandbox.com";
  const matchAll = vi.fn<() => Promise<Client[]>>().mockResolvedValue([]);
  const listeners = new Map<string, (event: unknown) => void>();
  vi.stubGlobal("Client", Client);
  vi.stubGlobal("self", {
    location: { origin },
    clients: { matchAll, get: async () => page },
    addEventListener: (type: string, handler: (event: unknown) => void) => listeners.set(type, handler),
  });
  await vi.importActual("../src/site-worker/main.js");

  function fetch(path: string, mode = "same-origin") {
    return new Promise<Response>(respondWith => listeners.get("fetch")!({
      request: { url: origin + path, method: "GET", headers: new Headers(), mode }, respondWith,
    }));
  }

  function connect() {
    matchAll.mockResolvedValue([page]);
    const port = {
      onmessage: undefined as ((event: { data: SiteRelayAnswer }) => void) | undefined,
      postMessage(request: SiteRelayRequest) {
        const value = request.type === "open"
          ? { kind: "file" as const, size: 2, entry: request.path, contentType: "text/css" }
          : Uint8Array.of(123, 125);
        port.onmessage!({ data: { id: request.id, ok: true, value } });
      },
    };
    listeners.get("message")!({ source: page, data: { type: SITE_PORT_MESSAGE }, ports: [port] });
  }
  return { page, matchAll, fetch, connect };
}

it("lets early assets share the incoming page's port before the page is listed", async () => {
  const { fetch, connect } = await startWorker();
  const assets = [fetch("/site.css"), fetch("/logo.svg")];
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(1);
  connect();
  for (const response of await Promise.all(assets)) {
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("{}");
  }
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps a port delivered while the list of open pages is in flight", async () => {
  const { fetch, matchAll, connect } = await startWorker();
  let resolve!: (clients: []) => void;
  matchAll.mockReturnValueOnce(new Promise<[]>(done => { resolve = done; }));
  const result = fetch("/site.css");
  expect(matchAll).toHaveBeenCalledOnce();
  connect();
  resolve([]);
  expect((await result).status).toBe(200);
});

it("waits for the incoming page if the previous page closes between opening and reading an asset", async () => {
  const { fetch, matchAll, page, connect } = await startWorker();
  connect();
  matchAll.mockResolvedValueOnce([page]).mockResolvedValueOnce([]);
  const asset = fetch("/site.css");
  await vi.advanceTimersByTimeAsync(0);
  expect(matchAll).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(1);
  connect();
  expect(await (await asset).text()).toBe("{}");
  expect(vi.getTimerCount()).toBe(0);
});

it("asks a newly listed page once if an earlier asset is already waiting", async () => {
  const { fetch, matchAll, page, connect } = await startWorker();
  const first = fetch("/site.css");
  await vi.advanceTimersByTimeAsync(0);
  matchAll.mockResolvedValue([page]);
  const rest = [fetch("/logo.svg"), fetch("/font.woff2")];
  await vi.advanceTimersByTimeAsync(0);
  expect(page.postMessage).toHaveBeenCalledExactlyOnceWith({ type: SITE_PORT_NEEDED_MESSAGE });
  connect();
  for (const res of await Promise.all([first, ...rest])) expect(res.status).toBe(200);
});

it("bootstraps navigation immediately and bounds the wait for an orphaned asset", async () => {
  const { fetch } = await startWorker();
  const asset = fetch("/site.css");
  const document = await fetch("/", "navigate");
  expect(await document.text()).toContain("Connecting to the Autonomi extension");
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await asset).status).toBe(503);
  expect(vi.getTimerCount()).toBe(0);
});
