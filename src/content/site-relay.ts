import { siteDomainOf, type Settings } from "../shared/settings.js";
import {
  siteAddressOf,
  SITE_BOOTSTRAP_ATTRIBUTE,
  SITE_PORT_MESSAGE,
  SITE_PORT_NEEDED_MESSAGE,
  SITE_PORT_READY_MESSAGE,
  SITE_RELAY_PORT,
  type SiteRelayAnswer,
  type SiteRelayRequest,
} from "../shared/site-domain.js";

/**
 * On a page of a website on the site domain, carry the requests of the site's
 * service worker to the extension and the answers back. A web page's service
 * worker cannot reach an extension itself, and it has no network client: the
 * files come from this extension, verified. The page's own scripts take no
 * part: they have no `chrome.runtime`, and the channel is held here.
 *
 * It runs with scripts turned off too, so the worker of a site opened earlier
 * learns to send its pages back to the extension.
 */
export function startSiteRelay(settings: Settings): void {
  const domain = siteDomainOf(settings);
  const workers = (navigator as Partial<Navigator>).serviceWorker;
  if (!workers || siteAddressOf(domain, location.origin) === undefined) return;

  const handPort = (): boolean => {
    const controller = workers.controller;
    if (!controller) return false;
    const channel = new MessageChannel();
    let extension: chrome.runtime.Port | undefined;
    const pending = new Set<number>();
    const disconnected = (id: number, message: string): void => {
      const answer: SiteRelayAnswer = { id, ok: false, message, disconnected: true };
      channel.port1.postMessage(answer);
    };
    const lostPort = (message: string): void => {
      extension = undefined;
      for (const id of pending) disconnected(id, message);
      pending.clear();
    };
    const connect = (): chrome.runtime.Port => {
      const port = chrome.runtime.connect({ name: SITE_RELAY_PORT });
      port.onMessage.addListener((answer: SiteRelayAnswer) => {
        if (extension !== port || !pending.delete(answer.id)) return;
        // File bytes move to the worker rather than being copied again.
        channel.port1.postMessage(answer, answer.ok && answer.value instanceof Uint8Array ? [answer.value.buffer] : []);
      });
      // A disconnect can strand a request already sent. Tell the site
      // worker immediately so its bounded retry can use another port.
      port.onDisconnect.addListener(() => {
        if (extension === port) lostPort("The connection to the extension closed");
      });
      return port;
    };
    channel.port1.onmessage = (event: MessageEvent<SiteRelayRequest>) => {
      pending.add(event.data.id);
      try {
        extension ??= connect();
        extension.postMessage(event.data);
      } catch (error) {
        lostPort(error instanceof Error ? error.message : String(error));
      }
    };
    controller.postMessage({ type: SITE_PORT_MESSAGE }, [channel.port2]);
    return true;
  };

  workers.addEventListener("message", (event: MessageEvent<{ readonly type?: string } | undefined>) => {
    if (event.data?.type === SITE_PORT_NEEDED_MESSAGE) handPort();
    if (event.data?.type === SITE_PORT_READY_MESSAGE) void replaceBootstrapPage();
  });
  workers.startMessages();
  if (!handPort()) workers.addEventListener("controllerchange", () => handPort());
}

/** The connecting page has done its work once the worker has a port: load the real page in its place. */
async function replaceBootstrapPage(): Promise<void> {
  if (document.readyState === "loading") {
    await new Promise((resolve) => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
  }
  if (document.querySelector(`[${SITE_BOOTSTRAP_ATTRIBUTE}]`)) location.reload();
}
