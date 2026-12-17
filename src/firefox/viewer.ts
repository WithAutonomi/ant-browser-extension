import { checkBootstrap } from "../shared/connection.js";
import { ANT_LINK_PREFIX, MAX_REWRITTEN_PAGE_BYTES } from "../shared/constants.js";
import { displayFileName, isActiveDocumentType, previewKind, type PreviewKind } from "../shared/content-type.js";
import { formatBytes } from "../shared/format.js";
import { parseSiteBody, viewerPath, type AntSource } from "../shared/link.js";
import { askBackground } from "../shared/messaging.js";
import { activeSiteDomain, loadSettings } from "../shared/settings.js";
import { siteUrl } from "../shared/site-domain.js";
import { fileNameOf } from "../shared/site.js";
import { readBlob } from "./blob.js";
import { staticPage } from "./site.js";

export async function showFirefoxFile(source: AntSource, download: boolean, expectedBootstrap: string): Promise<void> {
  const panel = document.querySelector<HTMLElement>("#file")!;
  const progress = document.querySelector<HTMLElement>("#file-size")!;
  const save = document.querySelector<HTMLAnchorElement>("#save-file")!;
  const sandbox = document.querySelector<HTMLAnchorElement>("#open-sandbox")!;
  const body = source.link.slice(ANT_LINK_PREFIX.length);
  const site = !download && source.entry === undefined ? parseSiteBody(body) ?? parseSiteBody(`${body}/`) : undefined;
  let page: { address: string; path: string } | undefined;
  if (site) {
    const { address } = site;
    let { path } = site;
    const link = ANT_LINK_PREFIX + address;
    let resolution = await askBackground({ type: "site", link, path, expectedBootstrap });
    // The link parser strips trailing slashes. Resolve a directory in place
    // so navigating to its canonical path cannot reload the same URL forever.
    if (resolution.kind === "redirect") {
      path = resolution.path;
      resolution = await askBackground({ type: "site", link, path, expectedBootstrap });
    }
    if (resolution.kind === "missing") throw new Error(`${link} has no file ${path}`);
    // A site lookup can cross a settings change on the way back from the
    // background. A redirect would resolve the same address on a new network.
    const settings = await loadSettings();
    checkBootstrap(expectedBootstrap, settings.bootstrapMultiaddr);
    if (resolution.kind === "files") {
      location.replace(viewerPath({ link }));
      return;
    }
    if (resolution.kind === "entry" && window === window.top) {
      const domain = activeSiteDomain(settings);
      if (domain) {
        sandbox.href = siteUrl(domain, address, path);
        if (settings.siteAutoOpen) {
          location.replace(sandbox.href);
          return;
        }
        sandbox.hidden = false;
      }
      page = { address, path };
    }
    if (resolution.kind === "file" || resolution.kind === "entry") source = { link, entry: resolution.entry };
  }

  const info = await askBackground({ type: "open", source, playback: false, expectedBootstrap });
  const name = displayFileName(fileNameOf(info.name), info.contentType);
  document.title = `${name} – Autonomi`;
  document.querySelector("#file-name")!.textContent = name;
  document.querySelector<HTMLElement>("#opening")!.hidden = true;
  progress.textContent = `Loading ${formatBytes(info.size)}…`;
  panel.hidden = false;
  const blob = await readBlob(source, info, (loaded) => {
    progress.textContent = `${formatBytes(loaded)} of ${formatBytes(info.size)}`;
  });
  progress.textContent = formatBytes(info.size);
  // Never navigate to an active network document under the extension origin.
  save.download = name;
  save.href = URL.createObjectURL(blob.slice(0, blob.size, "application/octet-stream"));
  save.hidden = false;
  const type = info.contentType.split(";", 1)[0]!.toLowerCase().trim();
  const kind = isActiveDocumentType(type) ? "text" : previewKind(type);
  const preview = document.querySelector("#preview")!;
  if (download || kind === "none") {
    if (window === window.top) save.click();
  } else if (page && type === "text/html" && blob.size <= MAX_REWRITTEN_PAGE_BYTES) {
    progress.textContent += " · Static view · Scripts off";
    preview.append(await staticPage(page.address, page.path, blob, info.networkId));
  } else {
    preview.append(filePreview(kind, type, name, blob));
  }
  document.body.dataset.state = "file";
}

function filePreview(kind: Exclude<PreviewKind, "none">, type: string, name: string, blob: Blob): HTMLElement {
  const tag = kind === "image" ? "img" : kind === "text" || kind === "pdf" ? "iframe" : kind;
  const element = document.createElement(tag);
  if (element instanceof HTMLMediaElement) element.controls = true;
  if (element instanceof HTMLIFrameElement) element.setAttribute("sandbox", "");
  if (element instanceof HTMLImageElement) element.alt = name;
  element.title = name;
  const previewType = kind === "text" ? "text/plain; charset=utf-8" : type;
  element.src = URL.createObjectURL(blob.slice(0, blob.size, previewType));
  return element;
}
