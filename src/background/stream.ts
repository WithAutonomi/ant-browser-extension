import {
  ANT_LINK_PREFIX,
  BLOCK_TIMEOUT_MS,
  MAX_REWRITTEN_PAGE_BYTES,
  PLAYER_PAGE,
  STREAM_BLOCK_BYTES,
  STREAM_PATH_PREFIX,
  VIEWER_PAGE,
} from "../shared/constants.js";
import { displayFileName, isActiveDocumentType, isTextual, previewKind } from "../shared/content-type.js";
import { parseStreamUrl, viewerPath, type AntSource, type StreamRequest } from "../shared/link.js";
import { rewriteSitePage, rewriteSiteStylesheet, sitePath } from "../shared/site.js";
import { addScriptsNotice, pageHasScripts, SITE_SCRIPTS_SETTINGS_ID } from "../shared/site-notice.js";
import { loadSettings } from "../shared/settings.js";
import { parseRange } from "../shared/range.js";
import type { FileInfo } from "../shared/protocol.js";
import { waitForRead } from "../shared/read-timeout.js";
import { askHost } from "./offscreen.js";
import { sandboxUrlOf, siteDomainUrl } from "./site-relay.js";

/** Request destinations that execute what they load. Network content never runs as extension code. */
const EXECUTABLE_DESTINATIONS = new Set<string>([
  "script",
  "worker",
  "sharedworker",
  "serviceworker",
  "audioworklet",
  "paintworklet",
  "xslt",
]);

/** Destinations that render a response as a document inside another page. */
const FRAME_DESTINATIONS = new Set<string>(["iframe", "frame", "object", "embed", "fencedframe"]);

/** Destinations that render a response as a document. */
const DOCUMENT_DESTINATIONS = new Set<string>(["document", ...FRAME_DESTINATIONS]);

/**
 * The extension pages other pages may frame: those any web page can already
 * load. The player stands in for `<video src="ant://…">`, and the viewer lists
 * a manifest of several files that a frame opens.
 */
const FRAMEABLE_PAGES = new Set<string>([`/${PLAYER_PAGE}`, `/${VIEWER_PAGE}`]);

/**
 * Applied to streamed responses. Documents made from network content get an
 * opaque origin and no script, so they cannot reach extension APIs.
 */
const SANDBOX_POLICY = "sandbox; default-src 'none'; img-src 'self' data: blob:; media-src 'self'; style-src 'unsafe-inline'";

/**
 * Audio and video opened directly become Chrome's built-in player, which then
 * requests the file again with byte ranges. A sandboxed player has an opaque
 * origin, so those requests would bypass this service worker and fail. The
 * player runs no page script, and active types never reach it (they are served
 * as plain text to documents), so it keeps the extension origin and only this
 * policy, which loads nothing but media from the extension. Chrome's PDF viewer
 * refuses to render in a sandbox either, and runs no page script, so PDFs get
 * no policy.
 */
const MEDIA_POLICY = "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'";

/**
 * Applied to the HTML pages of a website. A page loads
 * its stylesheets, images, fonts and media from the extension, which serves
 * them from the site, so it keeps the extension's origin instead of a
 * sandbox, whose opaque origin would bypass this service worker. It runs no
 * script, embeds no plugin, form or worker, and loads nothing from elsewhere,
 * so it cannot reach extension APIs or tell anyone what is being read. Its
 * frames may show only network content, which is itself served sandboxed or
 * under this policy. Chromium does not hold `chrome-extension:` frames to a
 * page's `frame-src`, so `handleStreamFetch` refuses the extension's own
 * pages to any frame itself.
 */
const SITE_PAGE_POLICY =
  "default-src 'none'; script-src 'none'; object-src 'none'; worker-src 'none'; " +
  `frame-src ${self.location.origin}${STREAM_PATH_PREFIX}; ` +
  "form-action 'none'; base-uri 'none'; img-src 'self' data:; media-src 'self'; font-src 'self' data:; " +
  "style-src 'self' 'unsafe-inline'";

/** Website responses name their page only to the site itself; elsewhere they send no referrer. */
const SITE_REFERRER_POLICY = "same-origin";

const HTML_TYPE = "text/html";
const CSS_TYPE = "text/css";

function contentSecurityPolicy(contentType: string): string | undefined {
  if (contentType === "application/pdf") return undefined;
  const kind = previewKind(contentType);
  return kind === "video" || kind === "audio" ? MEDIA_POLICY : SANDBOX_POLICY;
}

/**
 * Answer a request for `chrome-extension://<id>/ant/<link>` with the file's bytes.
 *
 * Supports HEAD and single byte ranges, so `<video>` and `<audio>` seek
 * natively and the browser's download manager can save large files without
 * holding them in memory. Returns `undefined` for any other URL.
 */
export function handleStreamFetch(request: Request, page?: string): Promise<Response> | undefined {
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return undefined;
  if (!url.pathname.startsWith(STREAM_PATH_PREFIX)) {
    // A website page shares the extension's origin, so it could otherwise
    // frame the popup or the network host and overlay or disturb them.
    if (FRAME_DESTINATIONS.has(request.destination) && !FRAMEABLE_PAGES.has(url.pathname)) {
      return Promise.resolve(textResponse(403, "Extension pages cannot be framed"));
    }
    return undefined;
  }
  const parsed = parseStreamUrl(url);
  if (!parsed) {
    // Opened as a page, the viewer explains what is wrong with the link.
    if (request.mode === "navigate") {
      return Promise.resolve(Response.redirect(viewerUrl(url.pathname.slice(STREAM_PATH_PREFIX.length)), 302));
    }
    return Promise.resolve(textResponse(400, "Not an Autonomi link"));
  }
  return answer(request, parsed, page);
}

function answer(request: Request, parsed: StreamRequest, page?: string): Promise<Response> {
  return route(request, parsed, page).catch((error: unknown) =>
    textResponse(502, `Could not load ${parsed.source.link}\n\n${error instanceof Error ? error.message : String(error)}`),
  );
}

/**
 * Opened as a page, a link to one file is the file itself, which the browser
 * shows or downloads as it would any other, unless the file is a website,
 * which opens at its root. A manifest of several files has no single file to
 * show, so it goes to the viewer's list instead, whether the link carries the
 * manifest or names the address it is stored at.
 */
async function route(request: Request, { source, download, site }: StreamRequest, page?: string): Promise<Response> {
  if (site !== undefined) return routeSite(request, source, site, download, page);
  if (opensAsPage(request, download) && source.entry === undefined) {
    const description = await askHost({ type: "describe", link: source.link });
    if (description.kind === "manifest" && description.entries.length !== 1) {
      return Response.redirect(chrome.runtime.getURL(viewerPath(source)), 302);
    }
    // What the file at an address opens as is what its root path opens as.
    if (description.kind === "file") return routeSite(request, source, "", download, page);
  }
  return serve(request, source, download, page);
}

/** Whether the response is shown as a page, in a tab or a frame, rather than saved or loaded by a page. */
function opensAsPage(request: Request, download: boolean): boolean {
  return request.mode === "navigate" && !download;
}

/** Serve a path at a file link: inside the website there, or among the files of the manifest there. */
async function routeSite(request: Request, source: AntSource, path: string, download: boolean, page?: string): Promise<Response> {
  const address = addressOf(source);
  const resolution = await askHost({ type: "site", link: source.link, path });
  if (resolution.kind === "entry" || resolution.kind === "redirect") {
    // Set to open in the sandbox, the page goes to its own origin on the site domain, where its scripts run.
    const onSiteDomain = await siteDomainUrl(request, address, path, download);
    if (onSiteDomain) return Response.redirect(onSiteDomain, 302);
  }
  switch (resolution.kind) {
    case "not-site":
      // A typed link often ends in a slash; the file is still the file. A
      // path after a file's address is the name its link gives it.
      return serve(request, path === "" ? source : { link: source.link, entry: path }, download, page);
    case "files":
      // Opened as a page, the manifest's files are listed. Saved, or loaded by a page, it is the file it is.
      if (!opensAsPage(request, download)) return serve(request, source, download, page);
      return Response.redirect(chrome.runtime.getURL(viewerPath(source)), 302);
    case "file": {
      if (path !== "") return serve(request, { link: source.link, entry: resolution.entry }, download, page);
      // A manifest of one file opens as that file, shown under its own name.
      if (!opensAsPage(request, download)) return serve(request, source, download, page);
      return Response.redirect(chrome.runtime.getURL(sitePath(address, resolution.entry)), 302);
    }
    case "missing":
      return textResponse(404, `${source.link} has no file ${path}`, true);
    case "redirect":
      return Response.redirect(chrome.runtime.getURL(sitePath(address, resolution.path)), 302);
    case "entry": {
      // Shown under its own path, so the browser resolves the page's relative links from its directory.
      const canonical = sitePath(address, path);
      if (request.mode === "navigate" && new URL(request.url).pathname !== canonical) {
        return Response.redirect(chrome.runtime.getURL(canonical), 302);
      }
      return serve(request, { link: source.link, entry: resolution.entry }, download, page, true);
    }
  }
}

function addressOf(source: AntSource): string {
  return source.link.slice(ANT_LINK_PREFIX.length);
}

function viewerUrl(encodedBody: string): string {
  let body = encodedBody;
  try {
    body = decodeURIComponent(encodedBody);
  } catch {
    // Show it as it came.
  }
  return chrome.runtime.getURL(`/${VIEWER_PAGE}#${ANT_LINK_PREFIX}${body}`);
}

async function serve(request: Request, source: AntSource, download: boolean, page?: string, inSite = false): Promise<Response> {
  if (EXECUTABLE_DESTINATIONS.has(request.destination)) {
    return textResponse(403, "Autonomi content is never executed as extension code");
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return textResponse(405, "Method not allowed");
  }
  // A download has no page; the file stays open only while it transfers.
  const playback = !download && request.method !== "HEAD";
  const info = await askHost({ type: "open", source, playback, ...(page && playback ? { page } : {}) });
  const range = parseRange(request.headers.get("range"), info.size);
  if (!range) {
    return new Response(null, {
      status: 416,
      headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${info.size}`, "Cache-Control": "no-store" },
    });
  }
  const isDocument = request.mode === "navigate" || DOCUMENT_DESTINATIONS.has(request.destination);
  // A website's HTML is shown as a page, under a policy that runs nothing.
  const sitePage = inSite && !download && isDocument && baseType(info.contentType) === HTML_TYPE;
  const siteStylesheet = inSite && !download && !isDocument && baseType(info.contentType) === CSS_TYPE;
  if ((sitePage || siteStylesheet) && info.size <= MAX_REWRITTEN_PAGE_BYTES) {
    return siteTextResponse(request, source, info, sitePage);
  }
  // Opened as a page, text is shown as text: active types must not run, and
  // the browser would download other text types, such as Markdown, instead.
  const contentType =
    !sitePage && isDocument && (isActiveDocumentType(info.contentType) || isTextual(info.contentType))
      ? "text/plain; charset=utf-8"
      : info.contentType;
  const length = range.end - range.start + 1;
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "Content-Disposition": `${download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(displayFileName(info.name, info.contentType))}`,
    "Content-Length": String(length),
    "Content-Type": contentType,
    "X-Content-Type-Options": "nosniff",
  });
  const policy = sitePage ? SITE_PAGE_POLICY : contentSecurityPolicy(contentType);
  if (policy) headers.set("Content-Security-Policy", policy);
  if (inSite) headers.set("Referrer-Policy", SITE_REFERRER_POLICY);
  if (range.partial) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${info.size}`);
  const status = range.partial ? 206 : 200;
  if (request.method === "HEAD" || length === 0) return new Response(null, { status, headers });
  // A download is a bulk transfer; it waits behind page resources and players.
  const kind = previewKind(info.contentType);
  const media = playback && (kind === "audio" || kind === "video");
  const body = rangeStream(source, range.start, range.end, {
    background: download, media, networkId: info.networkId, signal: request.signal, ...(media && page ? { page } : {}),
  });
  return new Response(body, { status, headers });
}

/**
 * A website page or stylesheet, whole, with its links made to work from
 * where the extension serves it (see `rewriteSitePage`). The rewrite works on
 * the bytes as Latin-1 text, so a file in any encoding keeps every byte it
 * does not rewrite.
 */
async function siteTextResponse(request: Request, source: AntSource, info: FileInfo, isPage: boolean): Promise<Response> {
  const address = addressOf(source);
  const text = latin1Text(await readWhole(source, info));
  let rewritten = isPage ? rewriteSitePage(text, address) : rewriteSiteStylesheet(text, address);
  // A page opened in a tab says when it has scripts that are not running; a
  // page in a frame is part of another page, which is told for itself.
  if (isPage && request.destination === "document" && pageHasScripts(text)) {
    const settings = await loadSettings();
    const sandboxUrl = sandboxUrlOf(settings, address, request.url);
    rewritten = addScriptsNotice(rewritten, {
      ...(sandboxUrl ? { sandboxUrl } : {}),
      settingsUrl: `${chrome.runtime.getURL("popup.html")}#${SITE_SCRIPTS_SETTINGS_ID}`,
    });
  }
  const body = latin1Bytes(rewritten);
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Length": String(body.byteLength),
    "Content-Type": info.contentType,
    "Referrer-Policy": SITE_REFERRER_POLICY,
    "X-Content-Type-Options": "nosniff",
  });
  if (isPage) headers.set("Content-Security-Policy", SITE_PAGE_POLICY);
  return new Response(request.method === "HEAD" ? null : body, { status: 200, headers });
}

async function readWhole(source: AntSource, { size, networkId }: FileInfo): Promise<Uint8Array> {
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += STREAM_BLOCK_BYTES) {
    const length = Math.min(STREAM_BLOCK_BYTES, size - offset);
    bytes.set(await waitForRead(askHost({ type: "read", source, networkId, start: offset, length }), BLOCK_TIMEOUT_MS), offset);
  }
  return bytes;
}

/** Characters taken from bytes one to one, in arguments small enough for any engine. */
const LATIN1_SLICE = 0x8000;

function latin1Text(bytes: Uint8Array): string {
  let text = "";
  for (let offset = 0; offset < bytes.length; offset += LATIN1_SLICE) {
    text += String.fromCharCode(...bytes.subarray(offset, offset + LATIN1_SLICE));
  }
  return text;
}

function latin1Bytes(text: string): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) bytes[index] = text.charCodeAt(index);
  return bytes;
}

/** A media type without its parameters, such as `text/html` from `text/html; charset=utf-8`. */
function baseType(contentType: string): string {
  return contentType.split(";", 1)[0]!.trim().toLowerCase();
}

export function rangeStream(
  source: AntSource,
  start: number,
  end: number,
  { background, media, signal, page, networkId }: {
    background: boolean; media: boolean; signal?: AbortSignal; page?: string; networkId: string;
  },
): ReadableStream<Uint8Array> {
  let offset = start;
  const stream = new AbortController();
  const active = signal ? AbortSignal.any([signal, stream.signal]) : stream.signal;
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        if (offset > end) {
          controller.close();
          return;
        }
        const length = Math.min(STREAM_BLOCK_BYTES, end - offset + 1);
        const bytes = await waitForRead(
          askHost({ type: "read", source, networkId, start: offset, length, background, media, ...(page ? { page } : {}) }, active),
          BLOCK_TIMEOUT_MS,
          active,
        ).catch((error: unknown) => {
          stream.abort(error);
          throw error;
        });
        active.throwIfAborted();
        // A media pull can stop at a chunk boundary. Never advance past bytes
        // still owed to this response, or loop on a reader that made no progress.
        if (bytes.byteLength === 0 || bytes.byteLength > length || (!media && bytes.byteLength !== length)) {
          throw new Error(`Read ${bytes.byteLength} bytes at ${offset}, expected ${length}`);
        }
        controller.enqueue(bytes);
        offset += bytes.byteLength;
        if (offset > end) controller.close();
      },
      cancel() {
        stream.abort();
      },
    },
    // Pull one block at a time; the player's own buffering decides how far ahead to read.
    { highWaterMark: 1 },
  );
}

function textResponse(status: number, body: string, inSite = false): Response {
  return new Response(body, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Security-Policy": SANDBOX_POLICY,
      ...(inSite ? { "Referrer-Policy": SITE_REFERRER_POLICY } : {}),
    },
  });
}
