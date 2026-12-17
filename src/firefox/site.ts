import { ANT_LINK_PREFIX, MAX_REWRITTEN_PAGE_BYTES } from "../shared/constants.js";
import { isTextual } from "../shared/content-type.js";
import { isAntLink, parseSiteBody, parseSource, sourceKey, viewerPath, type AntSource } from "../shared/link.js";
import { askBackground } from "../shared/messaging.js";
import { loadSettings } from "../shared/settings.js";
import { readBlob } from "./blob.js";

// The parent fills in local asset URLs after the frame loads. The frame can
// never run script, submit forms, navigate the parent, or request remote data.
const POLICY = "default-src 'none'; base-uri 'none'; form-action 'none'; frame-src blob:; " +
  "style-src 'unsafe-inline' blob:; img-src blob: data:; media-src blob:; font-src blob: data:";
const ROOT = "https://site.invalid";
const RESOURCE_SELECTOR = "img[src], video[src], audio[src], source[src], video[poster], link[rel~=stylesheet][href], iframe[src]";
type AssetKind = "style" | "document" | "media";
const CSS_URL = /url\(\s*["']?([^"')]+?)["']?\s*\)/giu;

/** Resolve only local paths and explicit network links. The base is never fetched. */
export function siteSource(address: string, path: string, value: string): AntSource | undefined {
  if (!value || value.startsWith("#")) return undefined;
  if (isAntLink(value)) return parseSource(value);
  try {
    const url = new URL(value, new URL(path, ROOT));
    if (url.origin !== ROOT) return undefined;
    return { link: ANT_LINK_PREFIX + address + decodeURIComponent(url.pathname) };
  } catch {
    return undefined;
  }
}

/** Static sites have no HTTP server in Firefox. Keep the HTML in a scriptless
 * frame, and supply local images, media, stylesheets and fonts as blobs. */
export async function staticPage(address: string, path: string, blob: Blob, networkId: string): Promise<HTMLIFrameElement> {
  const { maxPageResourceBytes } = await loadSettings();
  const assets = new Map<string, Promise<string>>();
  const frame = document.createElement("iframe");
  frame.title = "Static website";
  // Allow the parent to update the frame DOM, but never grant allow-scripts.
  frame.sandbox.add("allow-same-origin");
  frame.referrerPolicy = "no-referrer";
  frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><meta name="referrer" content="no-referrer">${await blob.text()}`;
  frame.addEventListener("load", () => {
    const doc = frame.contentDocument;
    if (!doc || doc.URL !== "about:srcdoc") return;
    for (const anchor of doc.querySelectorAll<HTMLAnchorElement>("a[href], area[href]")) {
      const source = siteSource(address, path, anchor.getAttribute("href")!);
      if (!source) continue;
      const target = chrome.runtime.getURL(viewerPath(source));
      anchor.href = target;
      anchor.addEventListener("click", (event) => {
        event.preventDefault();
        location.assign(target);
      });
    }
    for (const element of doc.querySelectorAll(RESOURCE_SELECTOR)) {
      const kind = element.localName === "link" ? "style" : element.localName === "iframe" ? "document" : "media";
      if (kind === "document") element.setAttribute("sandbox", "");
      for (const attribute of kind === "style" ? ["href"] : ["src", "poster"]) {
        const value = element.getAttribute(attribute);
        if (!value) continue;
        const source = siteSource(address, path, value);
        if (!source) continue;
        void asset(source, kind).then((url) => {
          element.setAttribute(attribute, url);
          if (element.localName === "source") element.closest<HTMLMediaElement>("video, audio")?.load();
        }).catch(() => element.setAttribute("data-ant-state", "error"));
      }
    }
  }, { once: true });
  return frame;

  function asset(source: AntSource, kind: AssetKind): Promise<string> {
    const key = `${kind}:${sourceKey(source)}`;
    let pending = assets.get(key);
    if (!pending) {
      pending = load(source, kind);
      assets.set(key, pending);
    }
    return pending;
  }

  async function load(source: AntSource, kind: AssetKind): Promise<string> {
    const info = await askBackground({ type: "open", source, playback: false, networkId });
    if (info.size > maxPageResourceBytes || (kind === "style" && info.size > MAX_REWRITTEN_PAGE_BYTES)) {
      throw new Error("Site resource exceeds the size limit");
    }
    const data = await readBlob(source, info);
    const type = info.contentType.split(";", 1)[0]!.toLowerCase().trim();
    if (kind === "document") {
      if (!isTextual(type)) throw new Error("Only text documents can be embedded in static pages");
      return URL.createObjectURL(data.slice(0, data.size, "text/plain; charset=utf-8"));
    }
    if (kind === "media") {
      if (!/^(?:image|audio|video|font)\//u.test(type)) throw new Error("Unsupported site resource");
      // An SVG opened in another tab must never get the extension's origin.
      if (type === "image/svg+xml") return `data:image/svg+xml,${encodeURIComponent(await data.text())}`;
      return URL.createObjectURL(data.slice(0, data.size, type));
    }
    const css = await data.text();
    const sheet = parseSiteBody(source.link.slice(ANT_LINK_PREFIX.length));
    const replacements = new Map<string, string>();
    await Promise.all([...css.matchAll(CSS_URL)].map(async ([match, value]) => {
      const dependency = siteSource(sheet?.address ?? address, sheet?.path ?? path, value!);
      if (dependency) {
        const url = await asset(dependency, "media").catch(() => "");
        replacements.set(match, `url("${url}")`);
      }
    }));
    const rewritten = css.replace(CSS_URL, (match) => replacements.get(match) ?? match);
    return URL.createObjectURL(new Blob([rewritten], { type: "text/css" }));
  }
}
