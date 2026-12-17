import { checkBootstrap, isTransientConnectionError } from "../shared/connection.js";
import { loadSettings } from "../shared/settings.js";
import { showFirefoxFile } from "../firefox/viewer.js";
import { formatBytes } from "../shared/format.js";
import { ANT_LINK_PREFIX } from "../shared/constants.js";
import { isRetiredManifestLink, parseSiteBody, parseViewerHash, streamPath, viewerPath, type AntSource } from "../shared/link.js";
import { sitePath } from "../shared/site.js";
import { askBackground } from "../shared/messaging.js";
import { watchNetworkStatus } from "../pages/network-status.js";
import type { LinkDescription, ManifestEntryInfo } from "../shared/protocol.js";

// Chromium opens individual files at a URL served by its extension worker.
// In Firefox the viewer also reads and presents those files.
const STATUS_POLL_MS = 2000;
const FILE_BATCH_SIZE = 100;

const elements = {
  error: byId<HTMLElement>("error"),
  errorMessage: byId<HTMLElement>("error-message"),
  errorLink: byId<HTMLElement>("error-link"),
  entries: byId<HTMLElement>("entries"),
  manifestName: byId<HTMLElement>("manifest-name"),
  entryList: byId<HTMLUListElement>("entry-list"),
  fileRow: byId<HTMLTemplateElement>("file-row"),
  fileFilter: byId<HTMLInputElement>("file-filter"),
  fileCount: byId<HTMLElement>("file-count"),
  moreFiles: byId<HTMLButtonElement>("more-files"),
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
  const site = parseSiteBody(source.link.slice(ANT_LINK_PREFIX.length));
  if (site && !FIREFOX) {
    location.replace(sitePath(site.address, site.path));
    return;
  }
  const hash = location.hash;
  let bootstrap: string | undefined;
  try {
    if (FIREFOX) byId("opening").hidden = false;
    bootstrap = (await loadSettings()).bootstrapMultiaddr;
    if (location.hash !== hash) return;
    checkBootstrap(retryBootstrap, bootstrap);
    const download = FIREFOX && new URLSearchParams(location.search).get("download") === "1";
    if (!site && !download && source.entry === undefined) {
      // Both inline manifests and manifests stored at an address can list files.
      const description = await askBackground({
        type: "describe", link: source.link, stored: true, expectedBootstrap: bootstrap,
      });
      // Settings may change while a successful reply is in transit.
      checkBootstrap(bootstrap, (await loadSettings()).bootstrapMultiaddr);
      if (location.hash !== hash) return;
      if (description.kind === "manifest" && description.entries.length !== 1) {
        showManifest(source, description);
        setState("manifest");
        return;
      }
    }
    if (FIREFOX) await showFirefoxFile(source, download, bootstrap);
    else location.replace(streamPath(source));
  } catch (error) {
    if (FIREFOX) byId("file").hidden = true;
    showError(error);
    if (retryBootstrap === undefined && bootstrap !== undefined && isTransientConnectionError(error)) {
      retryWhenConnected = () => {
        if (location.hash !== hash) return;
        elements.error.hidden = true;
        void show(source, bootstrap);
      };
    }
  } finally {
    if (FIREFOX) byId("opening").hidden = true;
  }
}

function showManifest(source: AntSource, description: Extract<LinkDescription, { kind: "manifest" }>): void {
  document.title = `${description.name ?? "Manifest"} – Autonomi`;
  elements.manifestName.textContent = description.name ?? "Files in this manifest";
  // The files of a manifest stored at an address have paths of their own under it.
  const address = FIREFOX ? undefined : parseSiteBody(`${source.link.slice(ANT_LINK_PREFIX.length)}/`)?.address;
  const filePath = FIREFOX ? viewerPath : streamPath;
  const { entryList, fileFilter, fileCount, moreFiles } = elements;
  const { entries } = description;
  let matches = entries;

  function fileRow(entry: ManifestEntryInfo): HTMLElement {
    const row = elements.fileRow.content.firstElementChild!.cloneNode(true) as HTMLElement;
    const link = row.querySelector<HTMLAnchorElement>(".file-link")!;
    const file = { link: source.link, entry: entry.name };
    link.href = address === undefined ? filePath(file) : sitePath(address, entry.name);
    link.querySelector("span")!.textContent = entry.name;
    const size = row.querySelector<HTMLElement>(".meta")!;
    size.hidden = entry.size === undefined;
    if (entry.size !== undefined) size.textContent = formatBytes(entry.size);
    const download = row.querySelector<HTMLAnchorElement>(".file-download")!;
    download.href = filePath(file, { download: true });
    download.title = "Download";
    download.setAttribute("aria-label", `Download ${entry.name}`);
    return row;
  }

  // A stored manifest can have thousands of entries. Search all of them, but
  // only create links for the rows the reader has asked to see.
  function appendBatch(): void {
    const start = entryList.childElementCount;
    const rows = matches.slice(start, start + FILE_BATCH_SIZE).map(fileRow);
    entryList.append(...rows);
    const shown = start + rows.length;
    moreFiles.hidden = shown === matches.length;
    if (start > 0) rows[0]?.querySelector("a")?.focus();
    if (entries.length === 0) fileCount.textContent = "This manifest lists no files.";
    else if (!matches.length) fileCount.textContent = "No matching files. Try another name or path.";
    else if (shown < matches.length) fileCount.textContent = `Showing ${shown} of ${matches.length} files`;
    else if (matches.length < entries.length) fileCount.textContent = `${shown} of ${entries.length} files`;
    else fileCount.textContent = `${shown} files`;
  }

  function filter(): void {
    const query = fileFilter.value.trim().toLowerCase();
    matches = query ? entries.filter((entry) => entry.name.toLowerCase().includes(query)) : entries;
    entryList.replaceChildren();
    appendBatch();
  }

  fileFilter.parentElement!.hidden = entries.length === 0;
  fileFilter.addEventListener("input", filter);
  moreFiles.addEventListener("click", appendBatch);
  filter();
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
