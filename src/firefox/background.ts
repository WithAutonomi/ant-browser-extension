import { openLink } from "../background/navigation.js";
import { serveSiteRelay } from "../background/site-relay.js";
import { AntHost } from "../offscreen/host.js";
import { createHostHandler } from "../offscreen/requests.js";
import { serveRequests } from "../shared/messaging.js";
import type { BackgroundRequest, HostRequest, ResponseOf } from "../shared/protocol.js";
import { loadSettings, onSettingsChanged } from "../shared/settings.js";
import { CONSENT_KEY, networkConsent } from "./consent.js";

// A persistent background page has WebRTC and storage, so every tab can use
// the same client directly. Apply saved network settings before the first read.
let host: AntHost | undefined;
let dispatch: ReturnType<typeof createHostHandler> | undefined;
let ready = start();

async function start(): Promise<void> {
  const consent = await networkConsent();
  if (consent === "pending") {
    await chrome.tabs.create({ url: chrome.runtime.getURL("consent.html"), active: true });
  }
  if (consent !== "native" && consent !== "accepted") return;
  const settings = await loadSettings();
  host = new AntHost();
  host.configure(settings);
  dispatch = createHostHandler(host);
}

chrome.storage.onChanged.addListener((changes, area) => {
  const change = changes[CONSENT_KEY];
  if (area !== "local" || !change || change.newValue === change.oldValue) return;
  if (change.newValue === true) {
    ready = start();
  } else {
    // Tear down the entire persistent WebRTC context, including pending connects.
    host = undefined;
    dispatch = undefined;
    location.reload();
  }
});

onSettingsChanged((settings, previous) => {
  if (settings.bootstrapMultiaddr !== previous.bootstrapMultiaddr || settings.stayConnected !== previous.stayConnected) {
    host?.configure(settings);
  }
});

async function askHost<Request extends HostRequest>(request: Request): Promise<ResponseOf<Request>> {
  await ready;
  if (!dispatch) throw new Error("Open Network access in the Autonomi toolbar menu to allow connections.");
  return dispatch(request);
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
