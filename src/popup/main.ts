import { networkConsent } from "../firefox/consent.js";
import { watchNetworkStatus } from "../pages/network-status.js";
import { loadSettings, saveSettings, siteDomainOf, type Settings } from "../shared/settings.js";
import { DEFAULT_SITE_DOMAIN, formatSiteDomain, parseSiteDomain } from "../shared/site-domain.js";
import { SITE_SCRIPTS_SETTINGS_ID } from "../shared/site-notice.js";

// Settings are changed only in the extension's own popup, never in a frame a
// page could cover or disguise.
if (window !== window.top) throw new Error("Settings are not shown in a frame");

if (FIREFOX) {
  void networkConsent().then((consent) => {
    if (consent === "native" || consent === "blocked") return;
    const link = document.createElement("a");
    link.id = "network-access";
    link.href = "consent.html";
    link.target = "_blank";
    link.textContent = consent === "accepted" ? "Network access · Allowed" : "Network access · Off";
    document.querySelector(".popup-body")!.prepend(link);
  });
}

const MEGABYTE = 1024 * 1024;
const STATUS_POLL_MS = 1000;

const notice = byId<HTMLElement>("daemon-notice");
// An upgrade can open the popup before the background's onInstalled write.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && changes.showDaemonNotice) notice.hidden = changes.showDaemonNotice.newValue !== true;
});
void chrome.storage.local.get("showDaemonNotice").then(({ showDaemonNotice }) => {
  notice.hidden = showDaemonNotice !== true;
});
byId<HTMLButtonElement>("dismiss-notice").addEventListener("click", () => {
  notice.hidden = true;
  void chrome.storage.local.remove("showDaemonNotice");
});

const pageResources = byId<HTMLInputElement>("page-resources");
const maxSize = byId<HTMLInputElement>("max-size");
const sizeDetail = byId<HTMLElement>("size-detail");
const stayConnected = byId<HTMLInputElement>("stay-connected");
const bootstrap = byId<HTMLInputElement>("bootstrap");
const networkName = byId<HTMLElement>("network-name");
const siteScripts = byId<HTMLInputElement>("site-scripts");
const siteAutoOpen = byId<HTMLInputElement>("site-auto-open");
const siteAutoOpenDetail = byId<HTMLElement>("site-auto-open-detail");
const siteDomain = byId<HTMLInputElement>("site-domain");
const siteScriptsState = byId<HTMLElement>("site-scripts-state");
const settingsError = byId<HTMLElement>("settings-error");
siteDomain.placeholder = DEFAULT_SITE_DOMAIN;

// Serialize read-modify-write operations, e.g. blurring the file limit by clicking a switch.
let pending = Promise.resolve();
function save(update: Partial<Settings>, saved?: (settings: Settings) => void): void {
  pending = pending.then(async () => {
    try {
      const settings = await saveSettings(update);
      settingsError.textContent = "";
      saved?.(settings);
      showSummary(settings);
    } catch {
      settingsError.textContent = "Could not save your settings. Try again.";
    }
  });
}

pageResources.addEventListener("change", () => {
  maxSize.disabled = !pageResources.checked;
  showLimit();
  save({ pageResources: pageResources.checked });
});
stayConnected.addEventListener("change", () => save({ stayConnected: stayConnected.checked }));
siteScripts.addEventListener("change", () => {
  siteAutoOpen.disabled = !siteScripts.checked;
  save({ siteScripts: siteScripts.checked });
});
siteAutoOpen.addEventListener("change", () => save({ siteAutoOpen: siteAutoOpen.checked }));

function showLimit(): void {
  const invalid = !maxSize.disabled && !maxSize.validity.valid;
  maxSize.setAttribute("aria-invalid", String(invalid));
  sizeDetail.dataset.state = invalid ? "error" : "";
  sizeDetail.textContent = invalid
    ? `Enter a whole number from ${maxSize.min} to ${maxSize.max} MB`
    : maxSize.disabled ? "Web page loading is off" : "Largest file a page can load";
}

maxSize.addEventListener("input", showLimit);
maxSize.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && maxSize.validity.valid) maxSize.blur();
});
maxSize.addEventListener("change", () => {
  if (maxSize.validity.valid) save({ maxPageResourceBytes: maxSize.valueAsNumber * MEGABYTE });
});

bindSettingForm("domain", siteDomain, "siteDomain");
bindSettingForm("network", bootstrap, "bootstrapMultiaddr");

function bindSettingForm(id: string, input: HTMLInputElement, key: "siteDomain" | "bootstrapMultiaddr"): void {
  const feedback = byId<HTMLElement>(`${id}-feedback`);
  input.addEventListener("input", () => {
    input.removeAttribute("aria-invalid");
    feedback.textContent = "";
    delete feedback.dataset.state;
  });
  byId<HTMLFormElement>(`${id}-form`).addEventListener("submit", (event) => {
    event.preventDefault();
    const draft = input.value;
    if (key === "siteDomain" && draft.trim() && !parseSiteDomain(draft)) {
      feedback.textContent = "Use a host like sites.example.org. Only localhost can use http.";
      feedback.dataset.state = "error";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return;
    }
    save({ [key]: draft }, (settings) => {
      if (input.value !== draft) return;
      input.value = settings[key];
      feedback.textContent = "Saved";
    });
  });
}

// Populate editable fields only once. Saving another preference must not replace a draft.
void loadSettings().then((settings) => {
  pageResources.checked = settings.pageResources;
  stayConnected.checked = settings.stayConnected;
  maxSize.value = String(Math.round(settings.maxPageResourceBytes / MEGABYTE));
  maxSize.disabled = !settings.pageResources;
  showLimit();
  bootstrap.value = settings.bootstrapMultiaddr;
  siteScripts.checked = settings.siteScripts;
  siteAutoOpen.checked = settings.siteAutoOpen;
  siteAutoOpen.disabled = !settings.siteScripts;
  siteDomain.value = settings.siteDomain;
  showSummary(settings);
});

function showSummary(settings: Settings): void {
  networkName.textContent = settings.bootstrapMultiaddr ? "Custom bootstrap node" : "Mainnet";
  siteAutoOpenDetail.textContent = !settings.siteScripts
    ? "Enable website scripts to use this option"
    : settings.siteAutoOpen ? "Sites open with scripts running" : "Choose when to run scripts on each site";
  siteScriptsState.textContent = settings.siteScripts
    ? `${settings.siteAutoOpen ? "Automatic" : "On request"} · ${formatSiteDomain(siteDomainOf(settings))}`
    : "Off · Static pages only";
}

// A toolbar popup can be shorter than the expanded settings.
for (const group of document.querySelectorAll<HTMLDetailsElement>(".setting-group")) {
  group.addEventListener("toggle", () => {
    if (group.open) group.scrollIntoView({ block: "nearest" });
  });
}

// A website's "scripts are switched off" notice links here, in a tab of its
// own. The fragment only opens the group; it changes and fills in nothing.
if (location.hash === `#${SITE_SCRIPTS_SETTINGS_ID}`) {
  document.body.classList.add("standalone");
  byId<HTMLDetailsElement>(SITE_SCRIPTS_SETTINGS_ID).open = true;
}

watchNetworkStatus(byId("status"), byId("status-text"), { intervalMs: STATUS_POLL_MS, whileVisible: true });

function byId<Element extends HTMLElement>(id: string): Element {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing #${id}`);
  return element as Element;
}
