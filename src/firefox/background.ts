import { openLink } from "../background/navigation.js";
import { serveSiteRelay } from "../background/site-relay.js";
import { AntHost } from "../offscreen/host.js";
import { handleHostRequest } from "../offscreen/requests.js";
import { serveRequests } from "../shared/messaging.js";
import type { BackgroundRequest, HostRequest, ResponseOf } from "../shared/protocol.js";
import { loadSettings, onSettingsChanged } from "../shared/settings.js";

// A persistent background page has WebRTC and storage, so every tab can use
// the same client directly. Apply saved network settings before the first read.
const host = new AntHost();
const ready = loadSettings().then((settings) => host.configure(settings));
onSettingsChanged((settings, previous) => {
  if (settings.bootstrapMultiaddr !== previous.bootstrapMultiaddr || settings.stayConnected !== previous.stayConnected) {
    host.configure(settings);
  }
});

async function askHost<Request extends HostRequest>(request: Request): Promise<ResponseOf<Request>> {
  await ready;
  return handleHostRequest(host, request);
}

serveSiteRelay(askHost);
serveRequests<BackgroundRequest>("background", async (request, sender) => {
  if (request.type === "open-link") {
    await openLink(request.source, request.disposition, sender.tab, request.download);
    return null;
  }
  // Firefox reads into blobs. No service-worker clients hold media readers open.
  if (request.type === "open-pages") return [];
  return askHost(request);
});
