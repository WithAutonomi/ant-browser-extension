import {
  ADDRESS_HEX_LENGTH,
  ANT_LINK_PREFIX,
  MANIFEST_MAGIC,
  MAX_LINK_LENGTH,
  STREAM_PATH_PREFIX,
  VIEWER_PAGE,
} from "./constants.js";

/**
 * One Autonomi file: an `ant://` link, plus the path or name of one entry when
 * the link is a manifest. In a page the entry is written as the link's fragment,
 * for example `ant://<base64 manifest>#photos/cat.jpg`.
 */
export interface AntSource {
  readonly link: string;
  readonly entry?: string;
}

const HEX_PATTERN = /^[0-9a-f]+$/iu;
const SITE_BODY_PATTERN = new RegExp(`^([0-9a-f]{${ADDRESS_HEX_LENGTH}})/(.*)$`, "iu");
const ANT_SCHEME_PATTERN = /^(?:ant|autonomi):\/\//iu;
const ENCODED_ANT_SCHEME_PATTERN = /^(?:ant|autonomi)%3a(?:%2f|\/){2}/iu;
const WHITESPACE_PATTERN = /\s/u;

export function isLegacyLink(value: string): boolean {
  return /^autonomi:\/\//iu.test(value.trim());
}

/** Whether an attribute value or typed text names an Autonomi resource. */
export function isAntLink(value: string): boolean {
  return ANT_SCHEME_PATTERN.test(value.trim());
}

/**
 * Turn what a user typed, pasted, or wrote in a page into a source.
 *
 * Accepts `ant://` links (scheme in any case, percent-encoded or not) and the
 * bare forms people paste: a 64-character hex address, or a DataMap or
 * manifest written as base64 or hex. Returns `undefined` for anything else,
 * `ant://manifest/...` links included, which the extension no longer opens.
 * The link body itself is validated when the file is opened.
 */
export function parseSource(input: string): AntSource | undefined {
  let text = input.trim();
  if (ENCODED_ANT_SCHEME_PATTERN.test(text)) {
    try {
      text = decodeURIComponent(text);
    } catch {
      return undefined;
    }
  }
  if (!ANT_SCHEME_PATTERN.test(text)) {
    const bare = text.split("#", 1)[0]!;
    if (!(bare.length === ADDRESS_HEX_LENGTH && HEX_PATTERN.test(bare)) && !isInlineBase64(bare)) return undefined;
    text = ANT_LINK_PREFIX + text;
  }
  let body = text.replace(ANT_SCHEME_PATTERN, "");
  let entry: string | undefined;
  const fragmentStart = body.indexOf("#");
  if (fragmentStart >= 0) {
    entry = safeDecode(body.slice(fragmentStart + 1)) || undefined;
    body = body.slice(0, fragmentStart);
  }
  // Link bodies are hex or base64url, so any escapes come from a URL that
  // carried the link, such as a search engine's query string.
  body = safeDecode(body) ?? "";
  const encodedFragmentStart = entry === undefined ? body.indexOf("#") : -1;
  if (encodedFragmentStart >= 0) {
    entry = body.slice(encodedFragmentStart + 1) || undefined;
    body = body.slice(0, encodedFragmentStart);
  }
  // The daemon accepted filename hints after either separator. Keep the
  // content address and let the browser derive a safe filename from the file.
  if (isLegacyLink(text)) body = body.split(/[?&]/u, 1)[0]!;
  if (RETIRED_MANIFEST_BODY_PATTERN.test(body)) return undefined;
  body = withoutTrailingSlashes(body);
  if (!body || body.length > MAX_LINK_LENGTH) return undefined;
  // Decoded site paths can include spaces, like manifest entries.
  if (WHITESPACE_PATTERN.test(body) && !parseSiteBody(body)) return undefined;
  const link = ANT_LINK_PREFIX + body;
  return entry === undefined ? { link } : { link, entry };
}

/** Write a source back as the link a person would share. */
export function formatSource(source: AntSource): string {
  return source.entry === undefined ? source.link : `${source.link}#${encodeURI(source.entry)}`;
}

/** A stable key for caching readers and page resources. */
export function sourceKey(source: AntSource): string {
  return source.entry === undefined ? source.link : `${source.link}\n${source.entry}`;
}

/**
 * The body of an `ant://manifest/<base64url>` link, which other Autonomi tools
 * write. The extension opens the same manifest as `ant://<base64>`, without
 * the `manifest/`.
 */
const RETIRED_MANIFEST_BODY_PATTERN = /^manifest\//iu;

/** Whether text is an `ant://manifest/...` link, so the viewer can say how to open it. */
export function isRetiredManifestLink(input: string): boolean {
  const text = safeDecode(input.trim()) ?? input;
  return ANT_SCHEME_PATTERN.test(text) && RETIRED_MANIFEST_BODY_PATTERN.test(text.replace(ANT_SCHEME_PATTERN, ""));
}

/** Base64 in either alphabet, with or without its padding. */
const BASE64_PATTERN = /^[A-Za-z0-9+/_-]+={0,2}$/u;
/** Base64 in the standard alphabet alone, whose digits include the slash. */
const STANDARD_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/u;
const BASE64_GROUP = 4;
const HEX_RADIX = 16;

/**
 * Whether a link body is base64 of bytes the link itself carries: longer
 * than an address, and not a path inside a website, which the same
 * characters can spell.
 */
function isInlineBase64(body: string): boolean {
  if (body.length <= ADDRESS_HEX_LENGTH || !BASE64_PATTERN.test(body)) return false;
  if (parseSiteBody(body)) return false;
  return body.replace(/=+$/u, "").length % BASE64_GROUP !== 1;
}

/**
 * A trailing slash is a common artifact of address bars and copy/paste. In
 * standard base64 a slash is a digit, so a body written in it keeps its own.
 */
function withoutTrailingSlashes(body: string): string {
  const stripped = body.replace(/\/+$/u, "");
  if (stripped === body || HEX_PATTERN.test(stripped)) return stripped;
  return STANDARD_BASE64_PATTERN.test(body) && isInlineBase64(body) ? body : stripped;
}

/**
 * Bytes a link carries as its whole body, `ant://<hex>` or `ant://<base64>`
 * (either alphabet, padded or not): a DataMap, or a manifest. Returns
 * `undefined` for an address or anything else.
 */
function inlineBytes(link: string): Uint8Array | undefined {
  const body = link.slice(ANT_LINK_PREFIX.length);
  if (body.length <= ADDRESS_HEX_LENGTH) return undefined;
  if (body.length % 2 === 0 && HEX_PATTERN.test(body)) {
    const bytes = new Uint8Array(body.length / 2);
    for (let index = 0; index < bytes.length; index += 1) {
      bytes[index] = Number.parseInt(body.slice(index * 2, index * 2 + 2), HEX_RADIX);
    }
    return bytes;
  }
  if (!isInlineBase64(body)) return undefined;
  try {
    const standard = body.replace(/=+$/u, "").replace(/-/gu, "+").replace(/_/gu, "/");
    return Uint8Array.from(atob(standard), (character) => character.charCodeAt(0));
  } catch {
    return undefined;
  }
}

function isManifest(bytes: Uint8Array): boolean {
  return MANIFEST_MAGIC.every((byte, index) => bytes[index] === byte);
}

/**
 * DataMap bytes written directly as the link, `ant://<hex DataMap>` or
 * `ant://<base64 DataMap>`: the bytes of a `.datamap` file, which open a
 * private file.
 *
 * A manifest that embeds the DataMap also gives the file its name. Returns
 * the bytes, or `undefined` for any other link.
 */
export function rawDataMapBytes(link: string): Uint8Array | undefined {
  const bytes = inlineBytes(link);
  return bytes && !isManifest(bytes) ? bytes : undefined;
}

/**
 * A manifest written directly as the link, `ant://<base64 .ant bytes>` (or
 * hex): the bytes of a `.ant` file. Returns `undefined` for any other link.
 */
export function inlineManifestBytes(link: string): Uint8Array | undefined {
  const bytes = inlineBytes(link);
  return bytes && isManifest(bytes) ? bytes : undefined;
}

export interface StreamUrlOptions {
  /** Serve as an attachment so the browser saves the file. */
  readonly download?: boolean;
}

/** Extension-relative URL the service worker answers with the file's bytes. */
export function streamPath(source: AntSource, options: StreamUrlOptions = {}): string {
  const body = source.link.slice(ANT_LINK_PREFIX.length);
  const query = new URLSearchParams();
  if (source.entry !== undefined) query.set("entry", source.entry);
  if (options.download) query.set("download", "1");
  const search = query.size > 0 ? `?${query}` : "";
  return `${STREAM_PATH_PREFIX}${encodeURIComponent(body)}${search}`;
}

export interface StreamRequest {
  readonly source: AntSource;
  readonly download: boolean;
  /**
   * Set for `/ant/<address>/<path>`: the decoded path inside the website at
   * the address, empty for its root.
   */
  readonly site?: string;
}

/** Read the source back out of a stream URL; `undefined` if it is not one. */
export function parseStreamUrl(url: URL): StreamRequest | undefined {
  if (!url.pathname.startsWith(STREAM_PATH_PREFIX)) return undefined;
  const body = safeDecode(url.pathname.slice(STREAM_PATH_PREFIX.length));
  if (!body) return undefined;
  const site = parseSiteBody(body);
  if (site) {
    return { source: { link: ANT_LINK_PREFIX + site.address }, download: url.searchParams.get("download") === "1", site: site.path };
  }
  const parsed = parseSource(ANT_LINK_PREFIX + body);
  if (!parsed) return undefined;
  // The entry arrives as a query parameter, or, from a typed link, as its fragment.
  const entry = url.searchParams.get("entry") ?? parsed.entry;
  return {
    source: entry === undefined ? { link: parsed.link } : { link: parsed.link, entry },
    download: url.searchParams.get("download") === "1",
  };
}

/**
 * A link body naming a path inside a website, `<address>/<path>`. The path is empty for the site's root.
 */
export function parseSiteBody(body: string): { readonly address: string; readonly path: string } | undefined {
  const match = SITE_BODY_PATTERN.exec(body);
  return match ? { address: match[1]!, path: match[2]! } : undefined;
}

/** Extension-relative URL of the viewer page for a source. */
export function viewerPath(source?: AntSource, { download = false }: StreamUrlOptions = {}): string {
  return `/${VIEWER_PAGE}${download ? "?download=1" : ""}${source ? `#${formatSource(source)}` : ""}`;
}

/** Read the source from the viewer's fragment, which may arrive percent-encoded. */
export function parseViewerHash(hash: string): AntSource | undefined {
  const text = hash.startsWith("#") ? hash.slice(1) : hash;
  return text ? parseSource(text) : undefined;
}

function safeDecode(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}
