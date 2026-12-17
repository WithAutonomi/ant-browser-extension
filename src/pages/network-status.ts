import { askBackground } from "../shared/messaging.js";
import type { HostStatus } from "../shared/protocol.js";

const PEER_ID_DISPLAY_LENGTH = 8;

const LABELS: Record<HostStatus["state"], (status: HostStatus) => string> = {
  idle: () => "Idle",
  connecting: () => "Connecting",
  connected: (status) => (status.network === "mainnet" ? "Mainnet" : "Custom network"),
  failed: () => "Offline",
};

/**
 * For the extension's own pages (the popup and the viewer), which have a
 * document; `src/shared/` is also built for the workers, which do not.
 *
 * Keep a network status badge up to date: its state for styling, a short
 * label, and the details as its tooltip. Asking for the status never starts
 * the network host. With `whileVisible`, a page left open in a background tab
 * stops asking, so it does not keep the service worker awake.
 */
export function watchNetworkStatus(
  badge: HTMLElement,
  label: HTMLElement,
  options: { readonly intervalMs: number; readonly whileVisible?: boolean; readonly onConnected?: () => void },
): void {
  let polling = false;

  async function poll(): Promise<void> {
    if (polling || (options.whileVisible && document.visibilityState !== "visible")) return;
    polling = true;
    try {
      show(await askBackground({ type: "status" }));
    } catch (error) {
      badge.dataset.state = "failed";
      if (label.textContent !== "Offline") label.textContent = "Offline";
      badge.title = error instanceof Error ? error.message : String(error);
    }
    setTimeout(() => {
      polling = false;
      void poll();
    }, options.intervalMs);
  }

  function show(status: HostStatus): void {
    if (status.state === "connected") options.onConnected?.();
    badge.dataset.state = status.state;
    // Only announce a change, never the same status on every poll.
    const text = LABELS[status.state](status);
    if (label.textContent !== text) label.textContent = text;
    const peer = status.peerId ? `\nBootstrap peer ${status.peerId.slice(0, PEER_ID_DISPLAY_LENGTH)}…` : "";
    const summary = status.state === "idle" ? "Connects when a file is opened" : `${status.state} to ${status.network}`;
    badge.title = `${summary}\n${status.message ?? ""}${peer}\nOpen files: ${status.openFiles}`.replace(/\n+/gu, "\n").trim();
  }

  if (options.whileVisible) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void poll();
    });
  }
  void poll();
}
