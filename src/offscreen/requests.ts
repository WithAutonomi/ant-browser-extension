import type { HostRequest, ResponseOf } from "../shared/protocol.js";
import { waitForRead } from "../shared/read-timeout.js";
import type { AntHost } from "./host.js";
import { READ_LIMIT_MS } from "./reads.js";

/** One handler per Chromium offscreen document or Firefox background host. */
export function createHostHandler(host: AntHost) {
  const pulls = new Map<string, AbortController>();

  function dispatch<Request extends HostRequest>(request: Request): Promise<ResponseOf<Request>>;
  async function dispatch(request: HostRequest): Promise<ResponseOf<HostRequest>> {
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
      // Bound the entire pull, including opening and reconnecting.
      const reading = host.recover(() => handle(request, pull.signal));
      return await waitForRead(reading, READ_LIMIT_MS, pull.signal);
    } catch (error) {
      pull.abort(error);
      throw error;
    } finally {
      pulls.delete(id);
    }
  }

  async function handle(request: Exclude<HostRequest, { type: "cancel-media" }>, signal?: AbortSignal): Promise<ResponseOf<HostRequest>> {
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
        return host.site(request.link, request.path, request.expectedBootstrap);
      case "open":
        return host.open(request.source, { ...request, detectType: request.detectType ?? true });
      case "read":
        return host.read(request.source, request.start, request.length, {
          ...request, background: request.background ?? false, ...(signal ? { signal } : {}),
        });
    }
  }

  return dispatch;
}
