import { DEFAULT_SITE_DOMAIN, formatSiteDomain, parseSiteDomain, type SiteDomain } from "./site-domain.js";

const MEBIBYTE = 1024 * 1024;

export interface Settings {
  /** Replace `ant://` sources in web pages (`<img>`, `<video>`, ...) with their content. */
  readonly pageResources: boolean;
  /** Largest file fetched whole for a page resource; larger ones open in the viewer instead. */
  readonly maxPageResourceBytes: number;
  /** Optional trusted WebRTC Direct multiaddress of a custom network; empty means mainnet. */
  readonly bootstrapMultiaddr: string;
  /**
   * Connect when the browser starts and stay connected. A client that has just
   * connected is still reaching the rest of the network, and its first lookups
   * take seconds longer than they do a few seconds later.
   */
  readonly stayConnected: boolean;
  /**
   * Let websites run their scripts in the sandbox: on their own subdomain of
   * the site domain. Off, websites are only static pages inside the extension.
   */
  readonly siteScripts: boolean;
  /**
   * Open a website in the sandbox straight away. Off, a website opens as a
   * static page, which offers a link to the sandbox when the page has scripts.
   */
  readonly siteAutoOpen: boolean;
  /** A site domain to use in place of the built-in one, such as `localhost:8791` for a local one; empty for the built-in one. See `site-domain.ts`. */
  readonly siteDomain: string;
}

export const DEFAULT_SETTINGS: Settings = Object.freeze({
  pageResources: true,
  maxPageResourceBytes: 256 * MEBIBYTE,
  bootstrapMultiaddr: "",
  stayConnected: true,
  siteScripts: true,
  siteAutoOpen: false,
  siteDomain: "",
});

export const MIN_PAGE_RESOURCE_BYTES = MEBIBYTE;
export const MAX_PAGE_RESOURCE_BYTES = 2048 * MEBIBYTE;

const SETTINGS_KEY = "settings";

export async function loadSettings(): Promise<Settings> {
  const stored = (await chrome.storage.local.get(SETTINGS_KEY))[SETTINGS_KEY] as Partial<Settings> | undefined;
  return normalizeSettings(stored);
}

export async function saveSettings(update: Partial<Settings>): Promise<Settings> {
  const next = normalizeSettings({ ...(await loadSettings()), ...update });
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

/** Call `listener` with the new settings whenever they change in any context. */
export function onSettingsChanged(listener: (settings: Settings, previous: Settings) => void): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[SETTINGS_KEY];
    if (area !== "local" || !change) return;
    listener(normalizeSettings(change.newValue as Partial<Settings>), normalizeSettings(change.oldValue as Partial<Settings>));
  });
}

// Versions before 0.3 stored the same preference under autoFetchInline.
export function normalizeSettings(value: (Partial<Settings> & { autoFetchInline?: boolean }) | undefined): Settings {
  const pageResources = value?.pageResources ?? value?.autoFetchInline;
  const maxBytes = Number(value?.maxPageResourceBytes);
  return {
    pageResources: typeof pageResources === "boolean" ? pageResources : DEFAULT_SETTINGS.pageResources,
    maxPageResourceBytes: Number.isSafeInteger(maxBytes)
      ? Math.min(MAX_PAGE_RESOURCE_BYTES, Math.max(MIN_PAGE_RESOURCE_BYTES, maxBytes))
      : DEFAULT_SETTINGS.maxPageResourceBytes,
    bootstrapMultiaddr:
      typeof value?.bootstrapMultiaddr === "string" ? value.bootstrapMultiaddr.trim() : DEFAULT_SETTINGS.bootstrapMultiaddr,
    stayConnected: typeof value?.stayConnected === "boolean" ? value.stayConnected : DEFAULT_SETTINGS.stayConnected,
    siteScripts: typeof value?.siteScripts === "boolean" ? value.siteScripts : DEFAULT_SETTINGS.siteScripts,
    siteAutoOpen: typeof value?.siteAutoOpen === "boolean" ? value.siteAutoOpen : DEFAULT_SETTINGS.siteAutoOpen,
    siteDomain: normalizeSiteDomain(value?.siteDomain),
  };
}

function normalizeSiteDomain(value: unknown): string {
  const domain = typeof value === "string" ? parseSiteDomain(value) : undefined;
  return domain ? formatSiteDomain(domain) : DEFAULT_SETTINGS.siteDomain;
}

const BUILT_IN_SITE_DOMAIN: SiteDomain = { scheme: "https", host: DEFAULT_SITE_DOMAIN };

/** The site domain of the sandbox: the one set, or the built-in one. */
export function siteDomainOf(settings: Settings): SiteDomain {
  return parseSiteDomain(settings.siteDomain) ?? BUILT_IN_SITE_DOMAIN;
}

/** The site domain websites run their scripts on: the sandbox, when it is in use. */
export function activeSiteDomain(settings: Settings): SiteDomain | undefined {
  return settings.siteScripts ? siteDomainOf(settings) : undefined;
}
