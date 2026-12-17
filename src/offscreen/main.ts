import { serveRequests } from "../shared/messaging.js";
import type { HostRequest } from "../shared/protocol.js";
import { waitForRead } from "../shared/read-timeout.js";
import { AntHost } from "./host.js";
import { READ_LIMIT_MS } from "./reads.js";

// Only the offscreen document the background creates is the host. A copy
// framed by a page would compete with it for every request.
if (window !== window.top) throw new Error("The network host does not run in a frame");

const host = new AntHost();

// Registered synchronously: the background relays its first request as soon as
// this document has loaded.
const pulls = new Map<string, AbortController>();
serveRequests<HostRequest>("offscreen", async (request) => {
  if (request.type === "cancel-media") {
    pulls.get(request.readId)?.abort();
    return null;
  }
  const id = request.type === "read" && request.media && !request.background && request.readId;
  if (!id) return host.recover(() => handle(request));
  if (pulls.has(id)) throw new Error("Duplicate media pull");
  const pull = new AbortController();
  pulls.set(id, pull);
  try {
    // Bound the entire pull, including opening, reconnecting and SDKs
    // that cannot withdraw an already dispatched range.
    const reading = host.recover(() => handle(request, pull.signal));
    return await waitForRead(reading, READ_LIMIT_MS, pull.signal);
  } catch (error) {
    pull.abort(error);
    throw error;
  } finally {
    pulls.delete(id);
  }
});

async function handle(request: HostRequest, signal?: AbortSignal): Promise<unknown> {
  signal?.throwIfAborted();
  switch (request.type) {
    case "status":
      return host.status();
    case "connect":
      return host.connect();
    case "configure":
      return host.configure(request.config);
    case "describe":
      return host.describe(request.link, request);
    case "site":
      return host.site(request.link, request.path);
    case "open":
      return host.open(request.source, {
        detectType: request.detectType ?? true,
        playback: request.playback ?? true,
        ...(request.page ? { page: request.page } : {}),
      });
    case "read":
      return host.read(request.source, request.start, request.length, {
        background: request.background ?? false,
        ...(request.networkId !== undefined ? { networkId: request.networkId } : {}),
        ...(request.siteNetwork !== undefined ? { siteNetwork: request.siteNetwork } : {}),
        media: request.media ?? false,
        ...(request.page ? { page: request.page } : {}),
        ...(signal ? { signal } : {}),
      });
  }
}
