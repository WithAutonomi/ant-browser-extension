import { ADDRESS_HEX_LENGTH, BLOCK_TIMEOUT_MS, SITE_QUESTION_TIMEOUT_MS, STREAM_BLOCK_BYTES } from "./constants.js";

/**
 * Websites that run their scripts. A website can open on its own subdomain of
 * a "site domain", `https://<address>.<site domain>/`, where the browser gives
 * it an origin of its own: its scripts run as that site, never as the
 * extension, and each site's storage is separate. The site domain serves only
 * a bootstrap page and a service worker (`src/site-worker/`); that worker
 * answers every request for its site with files this extension fetches and
 * verifies, which reach it through the content script.
 *
 * The site domain is a setting, so a local one (`localhost:<port>`) can stand
 * in for the public one. Without one, websites are static pages inside the
 * extension.
 */
export interface SiteDomain {
  /** `https`, or `http` for localhost, which browsers treat as secure. */
  readonly scheme: "https" | "http";
  /** Host and optional port, lower case, as written into URLs: `sites.example.org`, `localhost:8791`. */
  readonly host: string;
}

/**
 * The site domain the extension uses until another is set. It serves the
 * bootstrap page and the worker this repository builds, and nothing else.
 */
export const DEFAULT_SITE_DOMAIN = "autonomi-sandbox.com";

const LOCALHOST = "localhost";
const HOST_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?::\d{1,5})?$/u;
const SCHEME_PATTERN = /^(https?):\/\//u;

/**
 * Read a site domain as typed: a host with an optional port, and optionally
 * its scheme. Only localhost may use `http`, because a service worker needs a
 * secure context. Returns `undefined` for anything else, and for nothing.
 */
export function parseSiteDomain(text: string): SiteDomain | undefined {
  let rest = text.trim().toLowerCase();
  const scheme = SCHEME_PATTERN.exec(rest)?.[1];
  if (scheme) rest = rest.slice(scheme.length + "://".length);
  rest = rest.replace(/\/+$/u, "");
  if (!HOST_PATTERN.test(rest)) return undefined;
  const name = rest.split(":", 1)[0]!;
  const local = name === LOCALHOST || name.endsWith(`.${LOCALHOST}`);
  if (scheme === "http" && !local) return undefined;
  return { scheme: scheme === "https" || !local ? "https" : "http", host: rest };
}

/** A site domain as stored and shown: its host, with the scheme only where it is not the default for that host. */
export function formatSiteDomain(domain: SiteDomain): string {
  const parsed = parseSiteDomain(domain.host);
  return parsed?.scheme === domain.scheme ? domain.host : `${domain.scheme}://${domain.host}`;
}

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BASE32_BITS = 5;
const BYTE_BITS = 8;
const HEX_RADIX = 16;
const HEX_PER_BYTE = 2;
const ADDRESS_BYTES = ADDRESS_HEX_LENGTH / HEX_PER_BYTE;
/**
 * A site's address as a subdomain label: base32 without padding. A DNS label
 * holds 63 characters, one fewer than the address written as hex.
 */
export const SITE_LABEL_LENGTH = Math.ceil((ADDRESS_BYTES * BYTE_BITS) / BASE32_BITS);
const ADDRESS_PATTERN = new RegExp(`^[0-9a-f]{${ADDRESS_HEX_LENGTH}}$`, "iu");
const LABEL_PATTERN = new RegExp(`^[${BASE32_ALPHABET}]{${SITE_LABEL_LENGTH}}$`, "u");

/** The subdomain label of the website at `address` (64 hex characters). */
export function encodeSiteLabel(address: string): string {
  if (!ADDRESS_PATTERN.test(address)) throw new Error("A site address is 64 hex characters");
  let label = "";
  let buffer = 0;
  let bits = 0;
  for (let index = 0; index < address.length; index += HEX_PER_BYTE) {
    buffer = (buffer << BYTE_BITS) | Number.parseInt(address.slice(index, index + HEX_PER_BYTE), HEX_RADIX);
    bits += BYTE_BITS;
    while (bits >= BASE32_BITS) {
      bits -= BASE32_BITS;
      label += BASE32_ALPHABET[(buffer >>> bits) & (BASE32_ALPHABET.length - 1)];
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) label += BASE32_ALPHABET[(buffer << (BASE32_BITS - bits)) & (BASE32_ALPHABET.length - 1)];
  return label;
}

/** The address a subdomain label names, as hex; `undefined` if it is not the label of an address. */
export function decodeSiteLabel(label: string): string | undefined {
  if (!LABEL_PATTERN.test(label)) return undefined;
  let address = "";
  let buffer = 0;
  let bits = 0;
  for (const character of label) {
    buffer = (buffer << BASE32_BITS) | BASE32_ALPHABET.indexOf(character);
    bits += BASE32_BITS;
    if (bits >= BYTE_BITS) {
      bits -= BYTE_BITS;
      address += ((buffer >>> bits) & 0xff).toString(HEX_RADIX).padStart(HEX_PER_BYTE, "0");
      buffer &= (1 << bits) - 1;
    }
  }
  // An address has one spelling: the bits left over after its last byte are zero.
  return buffer === 0 && address.length === ADDRESS_HEX_LENGTH ? address : undefined;
}

/** Origin of the website at `address` on a site domain. */
export function siteOrigin(domain: SiteDomain, address: string): string {
  return `${domain.scheme}://${encodeSiteLabel(address)}.${domain.host}`;
}

/** URL of a path (decoded, without a leading slash) inside the website at `address`. */
export function siteUrl(domain: SiteDomain, address: string, path: string): string {
  return `${siteOrigin(domain, address)}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** The address of the website an origin belongs to, when the origin is a site of this domain. */
export function siteAddressOf(domain: SiteDomain, origin: string): string | undefined {
  const prefix = `${domain.scheme}://`;
  const suffix = `.${domain.host}`;
  if (!origin.startsWith(prefix) || !origin.endsWith(suffix)) return undefined;
  const address = decodeSiteLabel(origin.slice(prefix.length, origin.length - suffix.length));
  // The origin is the one this address gets, not another spelling of it.
  return address !== undefined && siteOrigin(domain, address) === origin ? address : undefined;
}

/** Name of the port a site's page opens to the extension. */
export const SITE_RELAY_PORT = "ant-site";

/** Largest read a site's worker asks for at once; one block of a streamed response. */
export const SITE_READ_BYTES = STREAM_BLOCK_BYTES;

/**
 * Version of the messages below. The site domain serves the worker and the
 * browser updates the extension, each in its own time, so a worker says which
 * version it speaks and the extension refuses one it does not know.
 */
export const SITE_RELAY_VERSION = 1;

/** What a site's service worker asks the extension. The site is the one whose page carries the request. */
export type SiteRelayRequest =
  /** Resolve a path (decoded, without a leading slash; empty for the root) and open its file. */
  | {
      readonly id: number;
      readonly type: "open";
      readonly version: number;
      readonly path: string;
      /** HEAD skips media probes. Older workers omit this flag. */
      readonly playback?: boolean;
    }
  /** Read bytes of an entry `open` named. */
  | {
      readonly id: number;
      readonly type: "read";
      /** Echo the binding returned on open. Absent with an older worker or extension. */
      readonly siteNetwork?: string;
      readonly entry: string;
      readonly start: number;
      readonly length: number;
      /** Absent on older workers, which stop listening after two minutes. */
      readonly timeoutMs?: number;
    };

/** Never extend a read past the local limit, even if a page requests more. */
export function siteReadTimeoutMs(timeoutMs?: number): number {
  return timeoutMs === SITE_QUESTION_TIMEOUT_MS ? BLOCK_TIMEOUT_MS : 115_000;
}

/** What a path of a site is. */
export type SiteOpened =
  | { readonly kind: "file"; readonly entry: string; readonly siteNetwork?: string; readonly size: number; readonly contentType: string }
  /** Another path of the same site, such as a folder named without its slash. */
  | { readonly kind: "redirect"; readonly path: string }
  | { readonly kind: "missing" }
  /** Not shown on the site domain: scripts are turned off, or the address is no website. `url` shows it instead. */
  | { readonly kind: "leave"; readonly url: string };

export type SiteRelayAnswer =
  | { readonly id: number; readonly ok: true; readonly value: SiteOpened | Uint8Array }
  /** `disconnected` when the page that carried the request can no longer reach the extension. */
  | { readonly id: number; readonly ok: false; readonly message: string; readonly disconnected?: boolean };

/** Messages between a site's service worker and the content script in its pages. */
export const SITE_PORT_MESSAGE = "ant-site-port";
export const SITE_PORT_NEEDED_MESSAGE = "ant-site-port-needed";
export const SITE_PORT_READY_MESSAGE = "ant-site-port-ready";

/** Marks the page that only connects a site's worker to the extension, and is replaced once it has. */
export const SITE_BOOTSTRAP_ATTRIBUTE = "data-ant-site-bootstrap";
