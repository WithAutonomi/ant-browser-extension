import { watchNetworkStatus } from "../pages/network-status.js";
import { loadSettings, saveSettings, siteDomainOf } from "../shared/settings.js";
import { DEFAULT_SITE_DOMAIN, formatSiteDomain, parseSiteDomain } from "../shared/site-domain.js";
import { SITE_SCRIPTS_SETTINGS_ID } from "../shared/site-notice.js";

// Settings are changed only in the extension's own popup, never in a frame a
// page could cover or disguise.
if (window !== window.top) throw new Error("Settings are not shown in a frame");

const MEGABYTE = 1024 * 1024;
const STATUS_POLL_MS = 1000;

const notice = byId<HTMLElement>("daemon-notice");
void chrome.storage.local.get("showDaemonNotice").then(({ showDaemonNotice }) => {
  notice.hidden = showDaemonNotice !== true;
});
byId<HTMLButtonElement>("dismiss-notice").addEventListener("click", () => {
  notice.hidden = true;
  void chrome.storage.local.remove("showDaemonNotice");
});

const status = byId<HTMLElement>("status");
const statusText = byId<HTMLElement>("status-text");
const pageResources = byId<HTMLInputElement>("page-resources");
const maxSize = byId<HTMLInputElement>("max-size");
const stayConnected = byId<HTMLInputElement>("stay-connected");
const bootstrap = byId<HTMLInputElement>("bootstrap");
const saveNetwork = byId<HTMLButtonElement>("save-network");
const networkName = byId<HTMLElement>("network-name");
const siteScripts = byId<HTMLInputElement>("site-scripts");
const siteAutoOpen = byId<HTMLInputElement>("site-auto-open");
const siteAutoOpenDetail = byId<HTMLElement>("site-auto-open-detail");
const siteDomain = byId<HTMLInputElement>("site-domain");
const saveSiteDomain = byId<HTMLButtonElement>("save-site-domain");
const siteScriptsState = byId<HTMLElement>("site-scripts-state");
const siteDomainDetail = byId<HTMLElement>("site-domain-detail");
const SITE_DOMAIN_HELP = siteDomainDetail.textContent;
siteDomain.placeholder = DEFAULT_SITE_DOMAIN;

pageResources.addEventListener("change", () => void saveSettings({ pageResources: pageResources.checked }));
stayConnected.addEventListener("change", () => void saveSettings({ stayConnected: stayConnected.checked }));
maxSize.addEventListener("change", () => {
  void saveSettings({ maxPageResourceBytes: Math.round(Number(maxSize.value) * MEGABYTE) }).then(showSettings);
});
saveNetwork.addEventListener("click", () => {
  void saveSettings({ bootstrapMultiaddr: bootstrap.value }).then(showSettings);
});

siteScripts.addEventListener("change", () => void saveSettings({ siteScripts: siteScripts.checked }).then(showSettings));
siteAutoOpen.addEventListener("change", () => void saveSettings({ siteAutoOpen: siteAutoOpen.checked }).then(showSettings));
saveSiteDomain.addEventListener("click", () => {
  const typed = siteDomain.value.trim();
  if (typed && !parseSiteDomain(typed)) {
    siteDomainDetail.textContent = "Not a domain. Write a host such as sites.example.org or localhost:8791; only localhost may use http.";
    siteDomainDetail.dataset.state = "error";
    return;
  }
  void saveSettings({ siteDomain: typed }).then(showSettings);
});

void loadSettings().then(showSettings);
watchNetworkStatus(status, statusText, { intervalMs: STATUS_POLL_MS });

// A website's "scripts are switched off" notice links here, in a tab of its
// own. The fragment only opens the group; it changes and fills in nothing.
if (location.hash === `#${SITE_SCRIPTS_SETTINGS_ID}`) {
  document.body.classList.add("standalone");
  byId<HTMLDetailsElement>(SITE_SCRIPTS_SETTINGS_ID).open = true;
}

function showSettings(settings: Awaited<ReturnType<typeof loadSettings>>): void {
  pageResources.checked = settings.pageResources;
  stayConnected.checked = settings.stayConnected;
  maxSize.value = String(Math.round(settings.maxPageResourceBytes / MEGABYTE));
  bootstrap.value = settings.bootstrapMultiaddr;
  networkName.textContent = settings.bootstrapMultiaddr ? "Custom bootstrap node" : "Mainnet";
  siteScripts.checked = settings.siteScripts;
  siteAutoOpen.checked = settings.siteAutoOpen;
  // Opening the sandbox by itself means nothing while websites may not use it.
  siteAutoOpen.disabled = !settings.siteScripts;
  siteAutoOpenDetail.textContent = settings.siteAutoOpen
    ? "On: sites open with their scripts running"
    : "Off: a site offers a link to its sandbox";
  siteDomain.value = settings.siteDomain;
  siteDomainDetail.textContent = SITE_DOMAIN_HELP;
  delete siteDomainDetail.dataset.state;
  siteScriptsState.textContent = settings.siteScripts
    ? `${settings.siteAutoOpen ? "Automatic" : "On request"}: ${formatSiteDomain(siteDomainOf(settings))}`
    : "Off: websites are static pages";
}

function byId<Element extends HTMLElement>(id: string): Element {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as Element;
}
