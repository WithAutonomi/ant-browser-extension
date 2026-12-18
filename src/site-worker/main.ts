import { SITE_QUESTION_TIMEOUT_MS } from "../shared/constants.js";
import { parseRange } from "../shared/range.js";
import {
  SITE_BOOTSTRAP_ATTRIBUTE,
  SITE_PORT_MESSAGE,
  SITE_PORT_NEEDED_MESSAGE,
  SITE_PORT_READY_MESSAGE,
  SITE_READ_BYTES,
  SITE_RELAY_VERSION,
  type SiteOpened,
  type SiteRelayAnswer,
  type SiteRelayRequest,
} from "../shared/site-domain.js";

declare const self: ServiceWorkerGlobalScope;

/**
 * The service worker of a website on the site domain (see
 * `shared/site-domain.ts`). The site domain serves this one script on every
 * subdomain; it holds no content and asks no server for any. It answers each
 * request for its site with the file the Autonomi extension sends, which
 * reaches it through the extension's content script in a page of the site.
 */

/** How long the pages of a site get to hand over a port after this worker restarted. */
const PORT_WAIT_MS = 2_000;
/** A request is asked again through another page when the page that carried it closed or lost the extension. */
const ATTEMPTS = 3;
/** How often a waiting request checks that the page carrying it is still open. */
const PAGE_CHECK_MS = 500;

/**
 * A site loads only itself: its own files, and what its pages make. Its pages
 * fetch nothing from another server, so a site that only shows pages cannot
 * tell anyone what is being read. This is not a seal against a site's own
 * scripts: one can send the tab to another address, as any link can, and open
 * a WebRTC connection, which no policy directive in Chrome refuses. No other
 * origin may frame a site, so no other page can dress it up and borrow a
 * click.
 */
const SITE_POLICY =
  "default-src 'self' data: blob:; " +
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' blob:; " +
  "style-src 'self' 'unsafe-inline' blob:; worker-src 'self' blob:; frame-src 'self' blob: data:; " +
  "form-action 'self'; base-uri 'self'; frame-ancestors 'self'";
const SITE_REFERRER_POLICY = "same-origin";

/** One port per open page of this site, each leading to the extension through that page. */
const ports = new Map<string, MessagePort>();
const pending = new Map<number, (answer: SiteRelayAnswer) => void>();
interface PagePort {
  readonly page: string;
  readonly port: MessagePort;
}

interface PortWait {
  readonly result: Promise<PagePort | undefined>;
  readonly asked: Set<string>;
  readonly handOver: (connection: PagePort) => void;
}

let waiting: PortWait | undefined;
let nextId = 0;

class NotConnected extends Error {}
class Disconnected extends Error {}

self.addEventListener("install", () => void self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("message", (event) => {
  const page = event.source;
  const port = event.ports[0];
  if ((event.data as { readonly type?: string } | undefined)?.type !== SITE_PORT_MESSAGE || !port || !(page instanceof Client)) return;
  ports.set(page.id, port);
  port.onmessage = (message: MessageEvent<SiteRelayAnswer>) => {
    const done = pending.get(message.data.id);
    if (done) {
      pending.delete(message.data.id);
      done(message.data);
    }
  };
  waiting?.handOver({ page: page.id, port });
  page.postMessage({ type: SITE_PORT_READY_MESSAGE });
});

self.addEventListener("fetch", (event) => {
  if (new URL(event.request.url).origin !== self.location.origin) return;
  event.respondWith(
    respond(event.request).catch((error: unknown) => {
      if (error instanceof NotConnected) {
        return event.request.mode === "navigate" ? connectingPage() : text(503, "The Autonomi extension is not connected");
      }
      return text(502, `Could not load this page from the Autonomi Network\n\n${error instanceof Error ? error.message : String(error)}`);
    }),
  );
});

async function respond(request: Request): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") return text(405, "Method not allowed");
  const path = decodePath(new URL(request.url).pathname);
  if (path === undefined) return text(400, "Not a path of this site");
  const opened = (await ask({
    type: "open", version: SITE_RELAY_VERSION, path, playback: request.method !== "HEAD",
  }, request.mode !== "navigate")) as SiteOpened;
  switch (opened.kind) {
    case "missing":
      return text(404, "This site has no such page");
    case "redirect":
      return Response.redirect(new URL(`/${opened.path.split("/").map(encodeURIComponent).join("/")}`, self.location.origin), 302);
    case "leave":
      // Only a page moves to the extension; a file of the site is not served from here.
      return request.mode === "navigate" ? Response.redirect(opened.url, 302) : text(403, "This site is shown by the Autonomi extension");
    case "file":
      return fileResponse(request, opened);
  }
}

type SiteFile = Extract<SiteOpened, { kind: "file" }>;

async function fileResponse(request: Request, file: SiteFile): Promise<Response> {
  const range = parseRange(request.headers.get("range"), file.size);
  if (!range) {
    return new Response(null, { status: 416, headers: { "Accept-Ranges": "bytes", "Content-Range": `bytes */${file.size}`, "Cache-Control": "no-store" } });
  }
  const length = range.end - range.start + 1;
  const headers = new Headers({
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "Content-Length": String(length),
    "Content-Security-Policy": SITE_POLICY,
    "Content-Type": file.contentType,
    "Referrer-Policy": SITE_REFERRER_POLICY,
    "X-Content-Type-Options": "nosniff",
  });
  if (range.partial) headers.set("Content-Range", `bytes ${range.start}-${range.end}/${file.size}`);
  const status = range.partial ? 206 : 200;
  if (request.method === "HEAD" || length === 0) return new Response(null, { status, headers });
  // The first block is read before the response begins. A page that is
  // navigating is the one carrying this request, and the browser discards it
  // as soon as the response starts; the new page can carry requests only once
  // it has bytes to parse. Most pages fit in this block whole.
  const first = await readBlock(file, range.start, range.end);
  return new Response(rangeStream(file, first, range.start + first.byteLength, range.end), { status, headers });
}

async function readBlock(file: SiteFile, offset: number, end: number): Promise<Uint8Array> {
  const length = Math.min(SITE_READ_BYTES, end - offset + 1);
  const bytes = (await ask({
    type: "read", entry: file.entry, start: offset, length, timeoutMs: SITE_QUESTION_TIMEOUT_MS,
    ...(file.siteNetwork !== undefined ? { siteNetwork: file.siteNetwork } : {}),
  })) as Uint8Array;
  if (bytes.byteLength !== length) throw new Error(`Read ${bytes.byteLength} bytes at ${offset}, expected ${length}`);
  return bytes;
}

/** `first`, already read, then the blocks from `next` to `end`. */
function rangeStream(file: SiteFile, first: Uint8Array, next: number, end: number): ReadableStream<Uint8Array> {
  let offset = next;
  let cancelled = false;
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        controller.enqueue(first);
        if (offset > end) controller.close();
      },
      async pull(controller) {
        const bytes = await readBlock(file, offset, end);
        if (cancelled) return;
        controller.enqueue(bytes);
        offset += bytes.byteLength;
        if (offset > end) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    },
    // One block at a time; the browser's own buffering decides how far ahead to read.
    { highWaterMark: 1 },
  );
}

type Question = SiteRelayRequest extends infer Request ? (Request extends unknown ? Omit<Request, "id"> : never) : never;

/** Ask the extension through a page of this site. */
async function ask(question: Question, waitForPage = true, attempts = ATTEMPTS): Promise<SiteOpened | Uint8Array> {
  const found = await getPort(waitForPage);
  if (!found) throw new NotConnected();
  try {
    return await send(found.page, found.port, question);
  } catch (error) {
    if (!(error instanceof Disconnected)) throw error;
    if (ports.get(found.page) === found.port) ports.delete(found.page);
    if (attempts <= 1) throw new NotConnected();
    return ask(question, waitForPage, attempts - 1);
  }
}

function send(page: string, port: MessagePort, question: Question): Promise<SiteOpened | Uint8Array> {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => {
      if (pending.delete(id)) fail(new Error("The Autonomi extension did not answer"));
    }, SITE_QUESTION_TIMEOUT_MS);
    // A page that closes takes its port with it without a word, so the answer would never come.
    const pageCheck = setInterval(() => {
      void self.clients.get(page).then((open) => {
        if (!open && pending.delete(id)) fail(new Disconnected("The page carrying the request closed"));
      });
    }, PAGE_CHECK_MS);
    const finish = (): void => {
      clearTimeout(timer);
      clearInterval(pageCheck);
    };
    const fail = (error: Error): void => {
      finish();
      reject(error);
    };
    pending.set(id, (answer) => {
      finish();
      if (answer.ok) resolve(answer.value);
      else reject(answer.disconnected ? new Disconnected(answer.message) : new Error(answer.message));
    });
    try {
      port.postMessage({ ...question, id });
    } catch {
      pending.delete(id);
      fail(new Disconnected("The page carrying the request disconnected"));
    }
  });
}

/** A port of an open page of this site. After this worker restarted it has none, and asks the pages. */
async function getPort(waitForPage: boolean): Promise<PagePort | undefined> {
  // A port arriving during matchAll can be newer than its snapshot.
  const previous = new Map(ports);
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const open = new Set(pages.map((page) => page.id));
  for (const [page, port] of previous) {
    if (!open.has(page) && ports.get(page) === port) ports.delete(page);
  }
  for (const [page, port] of ports) return { page, port };

  // Navigation needs the bootstrap document to create the first page. Its
  // stylesheets and other resources can arrive before that page is listed.
  if (pages.length === 0 && !waitForPage) return undefined;
  const request = (waiting ??= waitForPort());
  for (const page of pages) {
    if (request.asked.has(page.id)) continue;
    request.asked.add(page.id);
    page.postMessage({ type: SITE_PORT_NEEDED_MESSAGE });
  }
  return request.result;
}

function waitForPort(): PortWait {
  let handOver!: PortWait["handOver"];
  const result = new Promise<PagePort | undefined>((resolve) => {
    const timer = setTimeout(() => resolve(undefined), PORT_WAIT_MS);
    handOver = (connection) => {
      clearTimeout(timer);
      resolve(connection);
    };
  }).finally(() => {
    waiting = undefined;
  });
  return { result, handOver, asked: new Set() };
}

function decodePath(pathname: string): string | undefined {
  try {
    return decodeURIComponent(pathname.slice(1));
  } catch {
    return undefined;
  }
}

/**
 * Shown when no page of this site is open to reach the extension through.
 * The page it loads in becomes one: the extension's content script hands this
 * worker a port from it and loads the real page in its place.
 */
function connectingPage(): Response {
  const html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Connecting</title></head>' +
    `<body ${SITE_BOOTSTRAP_ATTRIBUTE} style="margin:0;min-height:100vh;display:grid;place-items:center;font:16px system-ui">` +
    "<p>Connecting to the Autonomi extension…</p></body></html>";
  return new Response(html, { headers: { "Cache-Control": "no-store", "Content-Type": "text/html; charset=utf-8" } });
}

function text(status: number, body: string): Response {
  return new Response(body, { status, headers: { "Cache-Control": "no-store", "Content-Type": "text/plain; charset=utf-8" } });
}
