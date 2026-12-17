import { EMBED_READ_CONCURRENCY, MAX_READ_BYTES } from "../shared/constants.js";
import { isTextual, resolveContentType } from "../shared/content-type.js";
import { isAntLink, isLegacyLink, parseSource, sourceKey, type AntSource } from "../shared/link.js";
import { askBackground } from "../shared/messaging.js";
import { isPlayerMessage, PLAYER_FLAGS, PLAYER_VALUES, playerPath, type PlayerOptions } from "../shared/player.js";
import type { FileInfo, TabDisposition } from "../shared/protocol.js";
import { loadSettings, onSettingsChanged, type Settings } from "../shared/settings.js";
import { startSiteRelay } from "./site-relay.js";
import { rewriteSrcset, srcsetLinks } from "./srcset.js";

/** Element attributes that can name a resource the page loads. */
const RESOURCE_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  IMG: ["src", "srcset"],
  SOURCE: ["src", "srcset"],
  VIDEO: ["src", "poster"],
  AUDIO: ["src"],
  TRACK: ["src"],
  IFRAME: ["src"],
  INPUT: ["src"],
  LINK: ["href"],
};

/** `<link>` relations whose target is a resource rather than a navigation. */
const RESOURCE_LINK_RELATIONS = new Set(["icon", "shortcut", "apple-touch-icon", "stylesheet", "preload", "prefetch"]);

const OBSERVED_ATTRIBUTES = ["src", "srcset", "poster", "href", "data-ant-src", "data-ant-embed"];

const SELECTOR = Object.entries(RESOURCE_ATTRIBUTES)
  .flatMap(([tag, attributes]) =>
    attributes.flatMap((attribute) =>
      ["ant", "autonomi"].map((scheme) =>
        attribute === "srcset" ? `${tag}[srcset*="${scheme}://" i]` : `${tag}[${attribute}^="${scheme}:" i]`,
      ),
    ),
  )
  .concat("img[data-ant-src]", "video[data-ant-src]", "audio[data-ant-src]", "[data-ant-embed]")
  .join(",");

/** Marks progress on the element, so page styles and scripts can follow it. */
const STATE_ATTRIBUTE = "data-ant-state";
const ERROR_ATTRIBUTE = "data-ant-error";

/**
 * Progress of each `ant://` attribute of an element, because one element can
 * have several (`<video src poster>`, `<img src srcset>`).
 */
type AttributeState = { readonly state: "loading" | "loaded" } | { readonly state: "error"; readonly message: string };
const elementStates = new WeakMap<Element, Map<string, AttributeState>>();

/** One object URL per source and page, shared by every element that uses it. */
const objectUrls = new Map<string, Promise<string>>();
/** Undefined until storage answers; elements found earlier wait for it in `objectUrl`. */
let settings: Settings | undefined;
const settingsLoaded = loadSettings().then((loaded) => {
  settings ??= loaded;
  return settings;
});
let observer: MutationObserver | undefined;

/**
 * Videos stream in a frame of the extension's player, because a web page
 * cannot stream from the extension itself. The frame takes the video's place;
 * the video stays in the page, hidden, so the page's references to it hold.
 */
interface Player {
  readonly frame: HTMLIFrameElement;
  /** Which attribute's progress the frame reports: the video's `src`, or a `<source>`. */
  readonly attribute: string;
  /** Whether the frame's shape waits for the video's own size. */
  readonly sizedByVideo: boolean;
}
const players = new WeakMap<HTMLVideoElement, Player>();
const PLAYER_ATTRIBUTE = "data-ant-player";
/** A player's shape until the video's own size is known. */
const DEFAULT_PLAYER_RATIO = "16 / 9";

start();

function start(): void {
  installLinkHandler();
  window.addEventListener("message", onPlayerMessage);
  // Wait for the saved preference before mounting any streaming players.
  void settingsLoaded.then((loaded) => {
    if (loaded.pageResources) observe();
    startSiteRelay(loaded);
  });
  onSettingsChanged((next) => {
    settings = next;
    if (next.pageResources) observe();
    else stopObserving();
  });
}

function stopObserving(): void {
  observer?.disconnect();
  observer = undefined;
}

function observe(): void {
  if (observer) return;
  observer = new MutationObserver((records) => {
    if (settings && !settings.pageResources) return;
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.target instanceof Element && record.attributeName) {
          processAttribute(record.target, record.attributeName);
        }
        continue;
      }
      for (const node of record.addedNodes) {
        if (node instanceof Element) scan(node);
      }
      for (const node of record.removedNodes) {
        if (node instanceof Element) removePlayers(node);
      }
    }
  });
  observer.observe(document, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: OBSERVED_ATTRIBUTES,
  });
  scan(document);
}

function scan(root: Element | Document): void {
  if (root instanceof Element && root.matches(SELECTOR)) processElement(root);
  for (const element of root.querySelectorAll(SELECTOR)) processElement(element);
}

function processElement(element: Element): void {
  if (element.hasAttribute("data-ant-src")) processAttribute(element, "data-ant-src");
  if (element.hasAttribute("data-ant-embed")) processAttribute(element, "data-ant-embed");
  for (const attribute of RESOURCE_ATTRIBUTES[element.tagName] ?? []) processAttribute(element, attribute);
}

// Older pages put media addresses in data attributes. Feed those into the
// normal src observer so the same file limits and document sandbox apply.
const legacyFrames = new WeakMap<Element, HTMLIFrameElement>();

function processLegacyAttribute(element: Element, attribute: string): void {
  const value = element.getAttribute(attribute);
  if (attribute === "data-ant-src") {
    if (value && isAntLink(value) && element.matches("img, video, audio") && element.getAttribute("src") !== value) {
      element.setAttribute("src", value);
    }
    return;
  }
  const previous = legacyFrames.get(element);
  if (!value || !isAntLink(value)) {
    previous?.remove();
    legacyFrames.delete(element);
    return;
  }
  const frame = previous ?? document.createElement("iframe");
  frame.setAttribute("sandbox", "");
  frame.title = "Autonomi content";
  frame.src = value;
  if (!previous) {
    legacyFrames.set(element, frame);
    element.append(frame);
  }
}

function processAttribute(element: Element, attribute: string): void {
  if (settings && !settings.pageResources) return;
  if (attribute === "data-ant-src" || attribute === "data-ant-embed") {
    processLegacyAttribute(element, attribute);
    return;
  }
  if (!(RESOURCE_ATTRIBUTES[element.tagName] ?? []).includes(attribute)) return;
  const value = element.getAttribute(attribute);
  if (!value) return;
  if (element.tagName === "LINK" && !isResourceLink(element)) return;
  if (element.tagName === "INPUT" && (element as HTMLInputElement).type !== "image") return;
  // Only Chromium can serve a player frame with byte ranges. Firefox uses
  // the same bounded blob path for video and audio, including <source>.
  const video = FIREFOX ? undefined : streamingVideo(element, attribute);
  if (video) {
    if (isAntLink(value)) mountPlayer(video, element === video ? "src" : "source", value);
    else unmountPlayer(video);
    return;
  }
  // The player shows an `ant://` poster itself.
  if (element instanceof HTMLVideoElement && attribute === "poster" && players.has(element)) return;
  if (attribute === "srcset") {
    if (srcsetLinks(value).length > 0) void replaceSrcset(element, value);
    else forget(element, attribute);
  } else if (isAntLink(value)) {
    void replaceUrl(element, attribute, value);
  } else {
    forget(element, attribute);
  }
}

async function replaceUrl(element: Element, attribute: string, value: string): Promise<void> {
  const source = parseSource(value);
  if (!source) {
    markFailed(element, attribute, `Not a valid Autonomi link: ${value}`);
    return;
  }
  track(element, attribute, { state: "loading" });
  try {
    if (element.tagName === "IFRAME" && !element.hasAttribute("sandbox")) {
      // A blob URL has the page's origin. Untrusted network documents must not.
      element.setAttribute("sandbox", "");
    }
    const url = await objectUrl(source, element.tagName === "IFRAME");
    // The page may have pointed the element elsewhere while this loaded.
    if (element.getAttribute(attribute) !== value) return;
    track(element, attribute, { state: "loaded" });
    element.setAttribute(attribute, url);
    reloadMedia(element);
  } catch (error) {
    if (element.getAttribute(attribute) === value) markFailed(element, attribute, error);
  }
}

async function replaceSrcset(element: Element, value: string): Promise<void> {
  track(element, "srcset", { state: "loading" });
  try {
    const replacements = new Map<string, string>();
    await Promise.all(
      srcsetLinks(value).map(async (link) => {
        const source = parseSource(link);
        if (!source) throw new Error(`Not a valid Autonomi link: ${link}`);
        replacements.set(link, await objectUrl(source));
      }),
    );
    if (element.getAttribute("srcset") !== value) return;
    track(element, "srcset", { state: "loaded" });
    element.setAttribute("srcset", rewriteSrcset(value, replacements));
    reloadMedia(element);
  } catch (error) {
    if (element.getAttribute("srcset") === value) markFailed(element, "srcset", error);
  }
}

/** A `<source>` change needs an explicit `load()` on its media element. */
function reloadMedia(element: Element): void {
  if (element.tagName !== "SOURCE") return;
  const media = element.parentElement;
  if (media instanceof HTMLMediaElement && (media.networkState === HTMLMediaElement.NETWORK_NO_SOURCE || media.error)) {
    media.load();
  }
}

/**
 * The video an attribute streams into: a `<video>`'s own `src`, or the `src`
 * of a `<source>` in a video that has none.
 */
function streamingVideo(element: Element, attribute: string): HTMLVideoElement | undefined {
  if (attribute !== "src") return undefined;
  if (element instanceof HTMLVideoElement) return element;
  const parent = element.parentElement;
  if (element.tagName === "SOURCE" && parent instanceof HTMLVideoElement && !parent.hasAttribute("src")) return parent;
  return undefined;
}

function mountPlayer(video: HTMLVideoElement, attribute: string, value: string): void {
  const source = parseSource(value);
  if (!source) {
    markFailed(video, attribute, `Not a valid Autonomi link: ${value}`);
    return;
  }
  const url = chrome.runtime.getURL(playerPath(source, playerOptions(video)));
  const existing = players.get(video);
  if (existing?.frame.isConnected) {
    if (existing.frame.src !== url) existing.frame.src = url;
  } else {
    players.set(video, createPlayer(video, url, attribute));
  }
  // Hidden, not removed, so the page's own references to it still work.
  video.style.setProperty("display", "none", "important");
  track(video, attribute, { state: "loading" });
}

function createPlayer(video: HTMLVideoElement, url: string, attribute: string): Player {
  const frame = document.createElement("iframe");
  for (const name of ["class", "style", "width", "height", "title"]) {
    const value = video.getAttribute(name);
    if (value !== null) frame.setAttribute(name, value);
  }
  frame.setAttribute(PLAYER_ATTRIBUTE, "");
  frame.title ||= video.getAttribute("aria-label") || "Video";
  frame.allow = "autoplay; fullscreen; picture-in-picture";
  // Styles written for the video do not reach the frame, so it takes the
  // common shape of one: the container's width, and the video's own aspect.
  const style = frame.style;
  style.border ||= "0";
  style.backgroundColor ||= "#000";
  if (!frame.hasAttribute("width")) style.width ||= "100%";
  const sizedByVideo = !(video.hasAttribute("width") && video.hasAttribute("height"));
  if (sizedByVideo) {
    if (!frame.hasAttribute("height")) style.height ||= "auto";
    style.aspectRatio ||= DEFAULT_PLAYER_RATIO;
  }
  frame.src = url;
  video.before(frame);
  return { frame, attribute, sizedByVideo };
}

function playerOptions(video: HTMLVideoElement): PlayerOptions {
  const options: PlayerOptions = {};
  for (const flag of PLAYER_FLAGS) if (video.hasAttribute(flag)) options[flag] = true;
  for (const name of PLAYER_VALUES) {
    const value = video.getAttribute(name);
    if (value !== null) options[name] = value;
  }
  return options;
}

function unmountPlayer(video: HTMLVideoElement): void {
  const player = players.get(video);
  if (!player) return;
  players.delete(video);
  player.frame.remove();
  video.style.removeProperty("display");
  forget(video, player.attribute);
}

function removePlayers(root: Element): void {
  const videos = root instanceof HTMLVideoElement ? [root] : [...root.querySelectorAll("video")];
  for (const video of videos) {
    const player = players.get(video);
    if (!player) continue;
    players.delete(video);
    player.frame.remove();
  }
}

/** The player frame reports the video's size and whether it plays. */
function onPlayerMessage(event: MessageEvent): void {
  if (!isPlayerMessage(event.data) || !event.source) return;
  for (const video of document.querySelectorAll("video")) {
    const player = players.get(video);
    if (!player || player.frame.contentWindow !== event.source) continue;
    const message = event.data;
    if (message.event === "size") {
      if (player.sizedByVideo && message.width > 0 && message.height > 0) {
        player.frame.style.aspectRatio = `${message.width} / ${message.height}`;
      }
    } else if (message.event === "ready") {
      track(video, player.attribute, { state: "loaded" });
    } else {
      markFailed(video, player.attribute, message.message);
    }
    return;
  }
}

function markFailed(element: Element, attribute: string, error: unknown): void {
  const message = error instanceof Error ? error.message : String(error);
  track(element, attribute, { state: "error", message });
  console.warn("[ant://]", message, element);
}

function track(element: Element, attribute: string, state: AttributeState): void {
  let states = elementStates.get(element);
  if (!states) elementStates.set(element, (states = new Map()));
  states.set(attribute, state);
  showState(element, states);
}

/**
 * The attribute no longer holds an `ant://` link: either this script replaced
 * it, or the page pointed it elsewhere. A loaded attribute keeps the element's
 * state; one the page abandoned stops counting.
 */
function forget(element: Element, attribute: string): void {
  const states = elementStates.get(element);
  const previous = states?.get(attribute);
  if (!states || !previous) return;
  states.delete(attribute);
  if (states.size > 0) showState(element, states);
  else if (previous.state !== "loaded") {
    element.removeAttribute(STATE_ATTRIBUTE);
    element.removeAttribute(ERROR_ATTRIBUTE);
  }
}

/** Loading while any attribute loads; otherwise failed if any failed; otherwise loaded. */
function showState(element: Element, states: ReadonlyMap<string, AttributeState>): void {
  const all = [...states.values()];
  const failure = all.find((entry) => entry.state === "error");
  const state = all.some((entry) => entry.state === "loading") ? "loading" : failure ? "error" : "loaded";
  // A video's player frame shows its state too, since the frame is what the page shows.
  const frame = element instanceof HTMLVideoElement ? players.get(element)?.frame : undefined;
  for (const target of frame ? [element, frame] : [element]) {
    target.setAttribute(STATE_ATTRIBUTE, state);
    if (failure?.state === "error") target.setAttribute(ERROR_ATTRIBUTE, failure.message);
    else target.removeAttribute(ERROR_ATTRIBUTE);
  }
}

function isResourceLink(element: Element): boolean {
  const relations = (element.getAttribute("rel") ?? "").toLowerCase().split(/\s+/u);
  return relations.some((relation) => RESOURCE_LINK_RELATIONS.has(relation));
}

/**
 * `asDocument` is for frames: text other than HTML is shown as plain text,
 * because the browser would otherwise download types such as Markdown, and a
 * sandboxed frame shows nothing instead.
 */
function objectUrl(source: AntSource, asDocument = false): Promise<string> {
  const key = asDocument ? `${sourceKey(source)}#document` : sourceKey(source);
  let url = objectUrls.get(key);
  if (!url) {
    url = fetchWhole(source).then((blob) => URL.createObjectURL(asDocument ? asDocumentBlob(blob) : blob));
    url.catch(() => objectUrls.delete(key));
    objectUrls.set(key, url);
  }
  return url;
}

function asDocumentBlob(blob: Blob): Blob {
  const type = blob.type.toLowerCase();
  return isTextual(type) && !type.includes("html") ? new Blob([blob], { type: "text/plain; charset=utf-8" }) : blob;
}

/** Fetch a file as a Blob through the extension's shared network client. */
async function fetchWhole(source: AntSource): Promise<Blob> {
  const current = settings ?? await settingsLoaded;
  if (!current.pageResources) throw new Error("Loading ant:// resources in pages is turned off");
  // The type comes from the first bytes read below, so do not wait for it here.
  const info: FileInfo = await askBackground({ type: "open", source, detectType: false });
  const limit = (settings ?? current).maxPageResourceBytes;
  if (info.size > limit) {
    throw new Error(
      `${info.name} is ${info.size} bytes, above the page-resource limit of ${limit} bytes. Open the link directly instead`,
    );
  }
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  for (let offset = 0; offset < info.size; offset += MAX_READ_BYTES) offsets.push(offset);
  let next = 0;
  const worker = async () => {
    while (next < offsets.length) {
      const index = next;
      next += 1;
      const start = offsets[index]!;
      const length = Math.min(MAX_READ_BYTES, info.size - start);
      parts[index] = await askBackground({ type: "read", source, networkId: info.networkId, start, length, background: true });
    }
  };
  await Promise.all(Array.from({ length: Math.min(EMBED_READ_CONCURRENCY, offsets.length) }, worker));
  const contentType = resolveContentType(info.contentType, info.name, parts[0] ?? new Uint8Array(0));
  return new Blob(parts as BlobPart[], { type: contentType });
}

/**
 * Open `ant://` links in the viewer. The browser cannot navigate to an unknown
 * scheme, so clicks on such links are taken over before it tries.
 */
function installLinkHandler(): void {
  const handle = (event: MouseEvent) => {
    if (event.defaultPrevented || (event.type === "click" && event.button !== 0)) return;
    if (event.type === "auxclick" && event.button !== 1) return;
    const anchor = event
      .composedPath()
      .find((target): target is HTMLAnchorElement | SVGAElement => target instanceof HTMLAnchorElement || target instanceof SVGAElement);
    const href = anchor && hrefOf(anchor);
    if (!href || !isAntLink(href)) return;
    const source = parseSource(href);
    if (!source) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    void askBackground({ type: "open-link", source, download: isLegacyLink(href), disposition: dispositionFor(event, anchor) });
  };
  window.addEventListener("click", handle, true);
  window.addEventListener("auxclick", handle, true);
}

function hrefOf(anchor: HTMLAnchorElement | SVGAElement): string | null {
  return anchor.getAttribute("href") ?? anchor.getAttribute("xlink:href");
}

function dispositionFor(event: MouseEvent, anchor: Element): TabDisposition {
  if (event.button === 1 || event.metaKey || event.ctrlKey) return event.shiftKey ? "foreground" : "background";
  if (event.shiftKey || anchor.getAttribute("target") === "_blank") return "foreground";
  return "current";
}
