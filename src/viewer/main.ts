import { checkBootstrap, isTransientConnectionError } from "../shared/connection.js";
import { formatBytes } from "../shared/format.js";
import { ANT_LINK_PREFIX } from "../shared/constants.js";
import { isRetiredManifestLink, parseSiteBody, parseViewerHash, streamPath, type AntSource } from "../shared/link.js";
import { loadSettings } from "../shared/settings.js";
import { sitePath } from "../shared/site.js";
import { askBackground } from "../shared/messaging.js";
import { watchNetworkStatus } from "../pages/network-status.js";
import type { LinkDescription } from "../shared/protocol.js";

/**
 * The viewer is only for what is not a single file: the extension's welcome
 * page, the list of a manifest's files, and an explanation of a link that
 * cannot be opened. A single file opens at its own URL, where the browser shows
 * or downloads it as it would any other file. Links are typed into the
 * browser's address bar, so the page has no field of its own for them.
 */
const STATUS_POLL_MS = 2000;

const elements = {
  error: byId<HTMLElement>("error"),
  errorMessage: byId<HTMLElement>("error-message"),
  errorLink: byId<HTMLElement>("error-link"),
  entries: byId<HTMLElement>("entries"),
  manifestName: byId<HTMLElement>("manifest-name"),
  entryList: byId<HTMLUListElement>("entry-list"),
  welcome: byId<HTMLElement>("welcome"),
  openSettings: byId<HTMLButtonElement>("open-settings"),
  version: byId<HTMLElement>("version"),
};

elements.version.textContent = chrome.runtime.getManifest().version;
let retryWhenConnected: (() => void) | undefined;
watchNetworkStatus(byId("status"), byId("status-text"), {
  intervalMs: STATUS_POLL_MS,
  whileVisible: true,
  onConnected() {
    const retry = retryWhenConnected;
    retryWhenConnected = undefined;
    retry?.();
  },
});

// The settings open in the extension's own popup. A page that frames this one
// gets no button for it.
if (window === window.top) {
  elements.openSettings.hidden = false;
  elements.openSettings.addEventListener("click", () => {
    chrome.action.openPopup().catch(() => {
      elements.openSettings.textContent = "Click the icon in the toolbar";
      elements.openSettings.disabled = true;
    });
  });
}

// Another link typed into the address bar after the viewer's URL.
window.addEventListener("hashchange", () => location.reload());

void show(parseViewerHash(location.hash));

async function show(source: AntSource | undefined, retryBootstrap?: string): Promise<void> {
  if (!source) {
    if (isRetiredManifestLink(location.hash.slice(1))) {
      showError(new Error("Links that start with ant://manifest/ are no longer opened. Remove “manifest/” from the link and open it again."));
    } else if (location.hash.length > 1) {
      showError(new Error("This is not an Autonomi link."));
    } else {
      elements.welcome.hidden = false;
      setState("welcome");
    }
    return;
  }
  // A page of a website: the service worker serves it, or says what is wrong.
  const site = parseSiteBody(source.link.slice(ANT_LINK_PREFIX.length));
  if (site) {
    location.replace(sitePath(site.address, site.path));
    return;
  }
  const hash = location.hash;
  let bootstrap: string | undefined;
  try {
    bootstrap = (await loadSettings()).bootstrapMultiaddr;
    if (location.hash !== hash) return;
    checkBootstrap(retryBootstrap, bootstrap);
    // An address may hold a manifest, which is listed like one a link carries.
    const description = await askBackground({
      type: "describe", link: source.link, stored: true, expectedBootstrap: bootstrap,
    });
    // A settings change can overtake a successful reply on its way back
    // from the host. A redirect would open the address on the new network.
    checkBootstrap(bootstrap, (await loadSettings()).bootstrapMultiaddr);
    if (location.hash !== hash) return;
    if (description.kind === "manifest" && source.entry === undefined && description.entries.length !== 1) {
      showManifest(source, description);
      setState("manifest");
      return;
    }
    // One file: replace this page with the file itself.
    location.replace(streamPath(source));
  } catch (error) {
    showError(error);
    if (retryBootstrap === undefined && bootstrap !== undefined && isTransientConnectionError(error)) {
      retryWhenConnected = () => {
        if (location.hash !== hash) return;
        elements.error.hidden = true;
        void show(source, bootstrap);
      };
    }
  }
}

function showManifest(source: AntSource, description: Extract<LinkDescription, { kind: "manifest" }>): void {
  document.title = `${description.name ?? "Manifest"} – Autonomi`;
  elements.manifestName.textContent = description.name ?? "Files in this manifest";
  // The files of a manifest stored at an address have paths of their own under it.
  const address = parseSiteBody(`${source.link.slice(ANT_LINK_PREFIX.length)}/`)?.address;
  elements.entryList.replaceChildren(
    ...description.entries.map((entry) => {
      const item = document.createElement("li");
      const link = document.createElement("a");
      link.href = address === undefined ? streamPath({ link: source.link, entry: entry.name }) : sitePath(address, entry.name);
      link.textContent = entry.name;
      item.append(link);
      if (entry.size !== undefined) {
        const size = document.createElement("span");
        size.className = "meta";
        size.textContent = formatBytes(entry.size);
        item.append(size);
      }
      return item;
    }),
  );
  if (description.entries.length === 0) {
    const empty = document.createElement("li");
    empty.textContent = "This manifest lists no files.";
    elements.entryList.append(empty);
  }
  elements.entries.hidden = false;
}

function showError(error: unknown): void {
  elements.errorMessage.textContent = error instanceof Error ? error.message : String(error);
  // What was asked for, as the address bar no longer shows it in a readable form.
  const asked = decodeSafely(location.hash.slice(1));
  elements.errorLink.textContent = asked;
  elements.errorLink.hidden = asked.length === 0;
  elements.error.hidden = false;
  setState("error");
}

/** Exposed on the body for styling and automated checks. */
function setState(state: "welcome" | "manifest" | "error"): void {
  document.body.dataset.state = state;
}

function decodeSafely(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

function byId<Element extends HTMLElement>(id: string): Element {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as Element;
}
