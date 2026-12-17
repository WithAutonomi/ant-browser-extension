import type { AntSource } from "./link.js";
import type { SiteResolution } from "./site.js";

/**
 * Firefox uses structured clone for messages. Chrome 148+ opts into it via the
 * manifest, so both browsers send byte arrays as copies.
 *
 * Every message is an envelope naming its target, because `runtime.sendMessage`
 * reaches every extension page. Firefox hosts the network client in its
 * background page. Chromium forwards network requests to the offscreen host.
 */
export type MessageTarget = "background" | "offscreen";

export interface Envelope<Request> {
  readonly target: MessageTarget;
  readonly request: Request;
}

export type Reply<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly error: SerializedError };

export interface SerializedError {
  readonly message: string;
  readonly code?: string;
}

/** Metadata of one opened file. */
export interface FileInfo {
  /** Opaque to the extension pages. Changes on host restart or network switch. */
  readonly networkId: string;
  readonly name: string;
  readonly size: number;
  /**
   * The detected type, or with `detectType: false` the declared or name-based
   * type, which is `application/octet-stream` when neither says anything.
   */
  readonly contentType: string;
}


export interface ManifestEntryInfo {
  /** Path inside the manifest, or the entry's address when it has none. */
  readonly name: string;
  readonly size?: number;
}

/** What a link points at: decided without network access, unless the manifest stored at an address was asked for. */
export type LinkDescription =
  | { readonly kind: "file" }
  | { readonly kind: "datamap" }
  | {
      readonly kind: "manifest";
      readonly name?: string;
      readonly entries: readonly ManifestEntryInfo[];
    };

export type ConnectionState = "idle" | "connecting" | "connected" | "failed";

export interface HostStatus {
  readonly state: ConnectionState;
  /** `mainnet`, or `custom` when a bootstrap address is configured. */
  readonly network: string;
  /** Last progress or failure message, for display. */
  readonly message?: string;
  readonly peerId?: string;
  readonly openFiles: number;
}

/**
 * Network settings the host needs. Offscreen documents only get `chrome.runtime`,
 * so the background reads settings from storage and pushes them.
 */
export interface HostConfig {
  /** Trusted WebRTC Direct multiaddress of a custom network; empty means mainnet. */
  readonly bootstrapMultiaddr: string;
  /** Connect now, reconnect after failures, and never disconnect while idle. */
  readonly stayConnected: boolean;
}

/** Requests the offscreen network host answers. */
export type HostRequest =
  | { readonly type: "status" }
  | { readonly type: "connect" }
  | { readonly type: "configure"; readonly config: HostConfig }
  | {
      readonly type: "describe";
      readonly link: string;
      /**
       * Also describe the manifest stored at an address when its files are
       * listed rather than opened as a website. This reads the file; without
       * it a link is described from its text alone.
       */
      readonly stored?: boolean;
      /** Keep a viewer lookup on its original bootstrap, including mainnet (""). */
      readonly expectedBootstrap?: string;
    }
  /**
   * Resolve a path at a file link: inside the website there, or among the
   * files of the manifest there, or learn that the file is neither. Fetches
   * the file's first bytes, and the whole file when it is a manifest small
   * enough to be read as one.
   */
  | { readonly type: "site"; readonly link: string; readonly path: string; readonly expectedBootstrap?: string }
  | {
      readonly type: "open";
      /** Bind a viewer or site lookup to the settings that started it. */
      readonly expectedBootstrap?: string;
      /** Embedded resources must use the network that opened the page. */
      readonly networkId?: string;
      readonly source: AntSource;
      /**
       * Default true: wait for the file's first bytes when its name and
       * metadata do not say its type, and read media ahead for a player.
       * Callers that read the whole file pass false and detect the type themselves.
       */
      readonly detectType?: boolean;
      /** Disable speculative media reads for attachments and header-only requests. */
      readonly playback?: boolean;
      /**
       * The page (service-worker client ID) that streams the file. A video or
       * audio file stays open while that page is open, so the player can seek
       * and resume without the file being looked up again.
       */
      readonly page?: string;
    }
  | {
      readonly type: "read";
      /** Bind subsequent blocks to the network that opened this response. */
      readonly networkId?: string;
      /** Sandboxed sites use a site-specific value instead of the host ID. */
      readonly siteNetwork?: string;
      readonly source: AntSource;
      readonly start: number;
      readonly length: number;
      /** Queue behind reads of smaller files, as page resources and downloads do. */
      readonly background?: boolean;
      /** Accept a positive prefix ending at a media chunk boundary. */
      readonly media?: boolean;
      /** Rebind the player if this pull needs a replacement reader. */
      readonly page?: string;
      /** Unique to one HTTP pull, even when two players read identical bytes. */
      readonly readId?: string;
    }
  | { readonly type: "cancel-media"; readonly readId: string };

export type TabDisposition = "current" | "foreground" | "background";

/** Requests only the background service worker answers. */
export type BackgroundOnlyRequest =
  | {
      readonly type: "open-link";
      readonly download?: boolean;
      readonly source: AntSource;
      readonly disposition: TabDisposition;
    }
  /** Which of these service-worker clients (pages) are still open. */
  | { readonly type: "open-pages"; readonly clients: readonly string[] };

export type BackgroundRequest = HostRequest | BackgroundOnlyRequest;

/** The value each request resolves to. */
export interface ResponseMap {
  status: HostStatus;
  connect: HostStatus;
  configure: HostStatus;
  describe: LinkDescription;
  site: SiteResolution;
  open: FileInfo;
  read: Uint8Array;
  "cancel-media": null;
  "open-link": null;
  "open-pages": string[];
}

export type ResponseOf<Request extends { type: keyof ResponseMap }> = ResponseMap[Request["type"]];
