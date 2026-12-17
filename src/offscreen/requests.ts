import type { HostRequest, ResponseOf } from "../shared/protocol.js";
import type { AntHost } from "./host.js";

/** Both the Chromium offscreen document and the Firefox background page own an AntHost. */
export function handleHostRequest<Request extends HostRequest>(host: AntHost, request: Request): Promise<ResponseOf<Request>>;
export async function handleHostRequest(host: AntHost, request: HostRequest): Promise<ResponseOf<HostRequest>> {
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
        ...(request.page ? { page: request.page } : {}),
      });
    case "read":
      return host.read(request.source, request.start, request.length, { background: request.background ?? false });
  }
}
