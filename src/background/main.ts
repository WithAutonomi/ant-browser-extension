import { parseSource, streamPath, viewerPath, type AntSource } from "../shared/link.js";
import { serveRequests } from "../shared/messaging.js";
import type { BackgroundRequest, TabDisposition } from "../shared/protocol.js";
import { searchRedirectRule, SEARCH_REDIRECT_RULE_ID } from "../shared/search-redirect.js";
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

serveSiteRelay();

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

chrome.runtime.onInstalled.addListener(({ reason, previousVersion }) => {
  void installSearchRedirect();
  if (reason === "update" && previousVersion && /^0\.[012](?:\.|$)/u.test(previousVersion)) {
    void chrome.storage.local.set({ showDaemonNotice: true });
    void chrome.storage.local.remove(["daemonStatus", "updateCache", "downloads", "uiLocale"]);
  }
});
chrome.runtime.onStartup.addListener(() => void installSearchRedirect());

// Whenever the worker starts, not only as the browser starts or the extension
// is installed: enabling the extension again fires neither of those events.
void connectAhead();

chrome.omnibox.onInputStarted.addListener(() => {
  chrome.omnibox.setDefaultSuggestion({
    description: "Open an Autonomi address or <match>ant://</match> link",
  });
});

chrome.omnibox.onInputChanged.addListener((text, suggest) => {
  const source = parseSource(text);
  chrome.omnibox.setDefaultSuggestion({
    description: source
      ? `Open <url>${escapeXml(shorten(source.link))}</url> from the Autonomi Network`
      : "Paste an Autonomi address or <match>ant://</match> link",
  });
  suggest([]);
});

chrome.omnibox.onInputEntered.addListener((text, disposition) => {
  const source = parseSource(text);
  const tabDisposition: TabDisposition =
    disposition === "newForegroundTab" ? "foreground" : disposition === "newBackgroundTab" ? "background" : "current";
  if (source) {
    void openLink(source, tabDisposition);
  } else {
    void chrome.tabs.update({ url: chrome.runtime.getURL(viewerPath()) });
  }
});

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

/**
 * Open a link at its file URL, which the browser shows or downloads like any
 * other file. A manifest of several files is redirected to the viewer's list.
 */
async function openLink(source: AntSource, disposition: TabDisposition, tab?: chrome.tabs.Tab, download = false): Promise<void> {
  const url = chrome.runtime.getURL(streamPath(source, { download }));
  if (disposition === "current") {
    if (tab?.id !== undefined) await chrome.tabs.update(tab.id, { url });
    else await chrome.tabs.update({ url });
    return;
  }
  await chrome.tabs.create({
    url,
    active: disposition === "foreground",
    ...(tab?.id !== undefined ? { openerTabId: tab.id } : {}),
    ...(tab?.index !== undefined ? { index: tab.index + 1 } : {}),
  });
}

async function installSearchRedirect(): Promise<void> {
  const origin = chrome.runtime.getURL("").replace(/\/$/u, "");
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [SEARCH_REDIRECT_RULE_ID],
    addRules: [searchRedirectRule(origin)],
  });
}

const OMNIBOX_LINK_DISPLAY_LENGTH = 72;

function shorten(text: string): string {
  return text.length > OMNIBOX_LINK_DISPLAY_LENGTH ? `${text.slice(0, OMNIBOX_LINK_DISPLAY_LENGTH - 1)}…` : text;
}

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/gu, (character) => `&#${character.charCodeAt(0)};`);
}
