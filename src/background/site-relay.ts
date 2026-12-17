import { siteNetworkToken } from "../shared/connection.js";
import { waitForRead } from "../shared/read-timeout.js";
import { ANT_LINK_PREFIX } from "../shared/constants.js";
import { viewerPath } from "../shared/link.js";
import type { HostRequest, ResponseOf } from "../shared/protocol.js";
import { serializeError } from "../shared/messaging.js";
import { activeSiteDomain, loadSettings, siteDomainOf, type Settings } from "../shared/settings.js";
import { sitePath } from "../shared/site.js";
import {
  siteAddressOf,
  siteOrigin,
  siteReadTimeoutMs,
  siteUrl,
  SITE_READ_BYTES,
  SITE_RELAY_PORT,
  SITE_RELAY_VERSION,
  type SiteOpened,
  type SiteRelayAnswer,
  type SiteRelayRequest,
} from "../shared/site-domain.js";

type AskHost = <Request extends HostRequest>(request: Request) => Promise<ResponseOf<Request>>;

/**
 * Websites that run their scripts live on their own subdomain of the site
 * domain (see `site-domain.ts`). This is the extension's side of that: it
 * sends a website's top-level pages there, and answers the service worker of
 * each site with the site's files.
 */

/**
 * Where a website page opens instead of inside the extension, when websites
 * open in the sandbox by themselves: its own origin on the site domain. Only
 * a page opened in a tab moves; a download, a frame and a file of the site
 * stay with the extension.
 */
export async function siteDomainUrl(request: Request, address: string, path: string, download: boolean): Promise<string | undefined> {
  if (download || request.mode !== "navigate" || request.destination !== "document") return undefined;
  const settings = await loadSettings();
  const domain = settings.siteAutoOpen ? activeSiteDomain(settings) : undefined;
  return domain ? siteUrl(domain, address, path) : undefined;
}

/**
 * The sandbox's URL for the website page the extension serves at `pageUrl`,
 * for the page's own link to it; none while the sandbox is not in use.
 */
export function sandboxUrlOf(settings: Settings, address: string, pageUrl: string): string | undefined {
  const domain = activeSiteDomain(settings);
  const root = sitePath(address, "");
  const { pathname } = new URL(pageUrl);
  // Both spell a path the same way, so the rest of the path carries over as it is.
  return domain && pathname.startsWith(root) ? `${siteOrigin(domain, address)}/${pathname.slice(root.length)}` : undefined;
}

/**
 * Answer the service workers of websites on the site domain. Each request
 * arrives through the content script in a page of the site, and the site it
 * is for is taken from that page's origin, never from the request: a site can
 * ask only for its own files.
 */
export function serveSiteRelay(askHost: AskHost): void {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== SITE_RELAY_PORT) return;
    // Firefox gives us the sender's URL without Chrome's separate origin field.
    const origin = FIREFOX && port.sender?.url ? new URL(port.sender.url).origin : port.sender?.origin;
    port.onMessage.addListener((request: SiteRelayRequest) => {
      void answer(askHost, origin, request)
        .then(
          (value): SiteRelayAnswer => ({ id: request.id, ok: true, value }),
          (error: unknown): SiteRelayAnswer => ({ id: request.id, ok: false, message: serializeError(error).message }),
        )
        .then((reply) => {
          try {
            port.postMessage(reply);
          } catch {
            // The page closed before its answer was ready.
          }
        });
    });
  });
}

async function answer(askHost: AskHost, origin: string | undefined, request: SiteRelayRequest): Promise<SiteOpened | Uint8Array> {
  const settings = await loadSettings();
  // The domain is matched even while scripts are off, so a site opened
  // earlier is sent back to its static pages.
  const domain = siteDomainOf(settings);
  const address = origin ? siteAddressOf(domain, origin) : undefined;
  if (address === undefined) throw new Error("This page is not a website on the extension's site domain");
  if (request.type === "open") {
    if (request.version !== SITE_RELAY_VERSION) throw new Error("The site domain's worker and this extension are different versions");
    return open(askHost, address, request.path, settings, request.playback !== false);
  }
  if (request.type === "read") {
    // Off means off for a page that was already open, too: no more of the site goes to the sandbox.
    if (!settings.siteScripts) throw new Error("Website scripts are switched off");
    return read(askHost, address, request);
  }
  throw new Error("Unknown request");
}

async function open(askHost: AskHost, address: string, path: string, settings: Settings, playback: boolean): Promise<SiteOpened> {
  if (typeof path !== "string") throw new Error("A path is text");
  const link = ANT_LINK_PREFIX + address;
  const leave = (path: string): SiteOpened => ({
    kind: "leave",
    url: chrome.runtime.getURL(FIREFOX ? viewerPath({ link: `${link}/${path}` }) : sitePath(address, path)),
  });
  if (!settings.siteScripts) return leave(path);
  const expectedBootstrap = settings.bootstrapMultiaddr;
  const resolution = await askHost({ type: "site", link, path, expectedBootstrap });
  switch (resolution.kind) {
    case "not-site":
      // The address is a file; the extension shows it as one.
      return leave("");
    case "files":
    case "file":
      // A manifest that is not a website: the extension lists its files and shows each as a file.
      return leave(path);
    case "missing":
      return { kind: "missing" };
    case "redirect":
      return { kind: "redirect", path: resolution.path };
    case "entry": {
      const info = await askHost({ type: "open", source: { link, entry: resolution.entry }, playback, expectedBootstrap });
      const siteNetwork = await siteNetworkToken(info.networkId, link);
      return { kind: "file", entry: resolution.entry, siteNetwork, size: info.size, contentType: info.contentType };
    }
  }
}

async function read(askHost: AskHost, address: string, request: Extract<SiteRelayRequest, { type: "read" }>): Promise<Uint8Array> {
  const { entry, start, length } = request;
  if (typeof entry !== "string" || !Number.isSafeInteger(start) || !Number.isSafeInteger(length) || start < 0 || length <= 0 || length > SITE_READ_BYTES) {
    throw new Error("Not a valid read");
  }
  const { siteNetwork } = request;
  if (siteNetwork !== undefined && (typeof siteNetwork !== "string" || !/^[a-f0-9]{64}$/u.test(siteNetwork))) {
    throw new Error("Invalid network identifier");
  }
  const reading = askHost({
    type: "read", source: { link: ANT_LINK_PREFIX + address, entry }, start, length,
    ...(siteNetwork !== undefined ? { siteNetwork } : {}),
  });
  return waitForRead(reading, siteReadTimeoutMs(request.timeoutMs));
}
