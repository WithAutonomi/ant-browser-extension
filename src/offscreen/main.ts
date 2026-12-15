import { serveRequests } from "../shared/messaging.js";
import type { HostRequest } from "../shared/protocol.js";
import { AntHost } from "./host.js";

// Only the offscreen document the background creates is the host. A copy
// framed by a page would compete with it for every request.
if (window !== window.top) throw new Error("The network host does not run in a frame");

const host = new AntHost();

// Registered synchronously: the background relays its first request as soon as
// this document has loaded.
serveRequests<HostRequest>("offscreen", (request) => host.recover(() => handle(request)));

async function handle(request: HostRequest): Promise<unknown> {
  switch (request.type) {
    case "status":
      return host.status();
    case "connect":
      return host.connect();
    case "configure":
      return host.configure(request.config);
    case "describe":
      return host.describe(request.link, { stored: request.stored ?? false });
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
        media: request.media ?? false,
      });
  }
}
