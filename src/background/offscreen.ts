import { OFFSCREEN_PAGE } from "../shared/constants.js";
import { sendRequest } from "../shared/messaging.js";
import type { HostRequest, ResponseOf } from "../shared/protocol.js";
import { loadSettings } from "../shared/settings.js";

let creating: Promise<void> | undefined;

/**
 * Create the offscreen document that hosts the network client, once.
 *
 * Service workers have no `RTCPeerConnection`, so the client lives in an
 * offscreen document, which Chrome keeps for as long as the extension runs.
 */
export async function ensureOffscreenDocument(): Promise<void> {
  // A document that exists while `creating` is set may not be configured yet.
  if (!creating && (await hasOffscreenDocument()) && !creating) return;
  creating ??= createAndConfigure().finally(() => {
    creating = undefined;
  });
  await creating;
}

async function createAndConfigure(): Promise<void> {
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PAGE,
      reasons: [chrome.offscreen.Reason.WEB_RTC],
      justification: "Hosts the Autonomi network client, which connects to storage nodes over WebRTC.",
    });
  } catch (error) {
    // Another event may have created it between the check and this call.
    if (!(await hasOffscreenDocument())) throw error;
  }
  await configureHost();
}

/** Push network settings to the host; it cannot read extension storage itself. */
export async function configureHost(): Promise<void> {
  const { bootstrapMultiaddr, stayConnected } = await loadSettings();
  await sendRequest("offscreen", { type: "configure", config: { bootstrapMultiaddr, stayConnected } });
}

export async function hasOffscreenDocument(): Promise<boolean> {
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    documentUrls: [chrome.runtime.getURL(OFFSCREEN_PAGE)],
  });
  return contexts.length > 0;
}

/** Send a request to the network host, creating it first if needed. */
export async function askHost<Request extends HostRequest>(
  request: Request,
  signal?: AbortSignal,
): Promise<ResponseOf<Request>> {
  signal?.throwIfAborted();
  await ensureOffscreenDocument();
  signal?.throwIfAborted();
  if (!signal || request.type !== "read" || !request.media || request.background) {
    return sendRequest("offscreen", request);
  }
  const readId = crypto.randomUUID();
  const cancel = () => {
    // The host may have gone away. Cancellation must never recreate it.
    void sendRequest("offscreen", { type: "cancel-media", readId }).catch(() => undefined);
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    return await sendRequest("offscreen", { ...request, readId });
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
