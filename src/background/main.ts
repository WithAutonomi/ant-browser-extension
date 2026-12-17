import { openLink } from "./navigation.js";
import { serveRequests } from "../shared/messaging.js";
import type { BackgroundRequest } from "../shared/protocol.js";
import { loadSettings, onSettingsChanged } from "../shared/settings.js";
import { askHost, configureHost, ensureOffscreenDocument, hasOffscreenDocument } from "./offscreen.js";
import { serveSiteRelay } from "./site-relay.js";
import { handleStreamFetch } from "./stream.js";

declare const self: ServiceWorkerGlobalScope;

// Event listeners are registered synchronously so a restarted worker receives
// the event that woke it.

// Extension pages opened while the worker installs or updates are not
// controlled by it, so their /ant/ requests would miss the fetch handler.
self.addEventListener("install", () => void self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  // A player's requests come from its page; a navigation creates the page.
  const response = handleStreamFetch(event.request, event.clientId || event.resultingClientId || undefined);
  if (response) event.respondWith(response);
});

serveSiteRelay(askHost);

serveRequests<BackgroundRequest>("background", async (request, sender) => {
  if (request.type === "open-link") {
    await openLink(request.source, request.disposition, sender.tab, request.download);
    return null;
  }
  if (request.type === "open-pages") {
    const open = new Set((await self.clients.matchAll({ type: "window", includeUncontrolled: true })).map((client) => client.id));
    return request.clients.filter((id) => open.has(id));
  }
  // Reporting status must not start the network host.
  if (request.type === "status" && !(await hasOffscreenDocument())) {
    return { state: "idle", network: (await loadSettings()).bootstrapMultiaddr ? "custom" : "mainnet", openFiles: 0 };
  }
  return askHost(request);
});

// Whenever the worker starts, not only as the browser starts or the extension
// is installed: enabling the extension again fires neither of those events.
void connectAhead();

onSettingsChanged((settings, previous) => {
  if (settings.bootstrapMultiaddr === previous.bootstrapMultiaddr && settings.stayConnected === previous.stayConnected) {
    return;
  }
  // A new host is configured as it is created; configuring connects it when it should stay connected.
  void hasOffscreenDocument().then((exists) => {
    if (exists) return configureHost();
    return settings.stayConnected ? ensureOffscreenDocument() : undefined;
  });
});

/**
 * With `stayConnected`, start the network host as the worker starts, so the
 * client has reached the network before a page asks for a file. Creating the
 * host configures it, and the host connects itself. A worker that wakes while
 * the host is running finds it and does nothing.
 */
async function connectAhead(): Promise<void> {
  const { stayConnected } = await loadSettings();
  if (stayConnected) await ensureOffscreenDocument();
}
