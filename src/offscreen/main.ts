import { serveRequests } from "../shared/messaging.js";
import type { HostRequest } from "../shared/protocol.js";
import { handleHostRequest } from "./requests.js";
import { AntHost } from "./host.js";

// Only the offscreen document the background creates is the host. A copy
// framed by a page would compete with it for every request.
if (window !== window.top) throw new Error("The network host does not run in a frame");

const host = new AntHost();

// Registered synchronously: the background relays its first request as soon as
// this document has loaded.
serveRequests<HostRequest>("offscreen", (request) => handleHostRequest(host, request));
