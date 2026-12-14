import { ANT_LINK_PREFIX, STREAM_PATH_PREFIX } from "./constants.js";
import { typeFromName } from "./content-type.js";
import { isAntLink, parseSiteBody, parseSource, streamPath } from "./link.js";

/**
 * Websites. A website is a `.ant` manifest with an index page at its root;
 * uploaded as a public file, its address opens as the site. Its pages are
 * served at `/ant/<address>/<path>`, so the relative links between them work
 * as they do on any web server.
 *
 * This is how the extension reads a manifest, as a web server reads a folder.
 * Nothing in the manifest says it is a website, and the ant CLI and client
 * know no websites.
 *
 * A single HTML file uploaded as a public file is a website too, of one
 * page: its address opens as that page, at the site's root.
 *
 * A manifest without an index page is not a website. Its address opens as the
 * list of its files, as a web server lists a folder that has no index, and
 * each file is served as a file at `/ant/<address>/<path>`.
 */

/**
 * The names of an index page, the preferred one first. One at a manifest's
 * root makes the manifest a website, and one in a directory is that
 * directory's page.
 */
export const SITE_INDEX_NAMES: readonly string[] = ["index.html", "index.htm"];

/** How a path inside a website resolves. */
export type SitePathResolution =
  /** Serve the entry with this name. */
  | { readonly kind: "entry"; readonly entry: string }
  /** Send the browser to this path instead, so relative links resolve from the right directory. */
  | { readonly kind: "redirect"; readonly path: string }
  | { readonly kind: "missing" };

/** How a path resolves in a manifest that is stored at an address and is not a website. */
export type FilesPathResolution =
  /** List the manifest's files. */
  | { readonly kind: "files" }
  /** Serve the entry with this name as a file, not as a page of a site. */
  | { readonly kind: "file"; readonly entry: string }
  | { readonly kind: "missing" };

/** What a path at an address resolves to; `not-site` when the address is an ordinary file. */
export type SiteResolution = SitePathResolution | FilesPathResolution | { readonly kind: "not-site" };

const DIRECTORY_SEPARATOR = "/";

/**
 * The index page of a directory among a manifest's entry names: `directory`
 * is empty for the root, and otherwise ends in a slash. A manifest is a
 * website exactly when its root has one.
 */
export function siteIndexOf(names: ReadonlySet<string>, directory = ""): string | undefined {
  return SITE_INDEX_NAMES.map((name) => directory + name).find((entry) => names.has(entry));
}

/**
 * Resolve `path` (decoded, without a leading slash; empty for the site's
 * root) against a website's entry names. A directory serves its index page;
 * a directory named without its trailing slash is redirected to it, as web
 * servers do.
 */
export function resolveSitePath(names: ReadonlySet<string>, path: string): SitePathResolution {
  if (path === "" || path.endsWith(DIRECTORY_SEPARATOR)) {
    const entry = siteIndexOf(names, path);
    return entry === undefined ? { kind: "missing" } : { kind: "entry", entry };
  }
  if (names.has(path)) return { kind: "entry", entry: path };
  if (siteIndexOf(names, path + DIRECTORY_SEPARATOR) !== undefined) return { kind: "redirect", path: path + DIRECTORY_SEPARATOR };
  return { kind: "missing" };
}

/**
 * Resolve `path` (decoded, without a leading slash; empty for the root)
 * against the entry names of a manifest that is not a website. The root is
 * the list of its files, or, as with a manifest link, the file itself when
 * there is only one. Any other path names a file exactly.
 */
export function resolveFilesPath(names: ReadonlySet<string>, path: string): FilesPathResolution {
  if (path === "") {
    const [only] = names;
    return names.size === 1 && only !== undefined ? { kind: "file", entry: only } : { kind: "files" };
  }
  return names.has(path) ? { kind: "file", entry: path } : { kind: "missing" };
}

const HTML_TYPE = "text/html";

/**
 * Resolve `path` in a one-file website, whose only page is the HTML file at
 * its address. `ant://<address>/<name>.html` is a common way to give such a
 * file a name; it is still the page, shown at the root. The page is served
 * under an index name, which nothing but its type depends on.
 */
export function resolvePagePath(path: string): SitePathResolution {
  if (path === "") return { kind: "entry", entry: SITE_INDEX_NAMES[0]! };
  const named = !path.includes(DIRECTORY_SEPARATOR) && typeFromName(path) === HTML_TYPE;
  return named ? { kind: "redirect", path: "" } : { kind: "missing" };
}

/** The file name a path ends in; empty for a directory. */
export function fileNameOf(path: string): string {
  return path.slice(path.lastIndexOf(DIRECTORY_SEPARATOR) + 1);
}

/** Extension-relative URL of a path inside the website at `address`. */
export function sitePath(address: string, path: string): string {
  return `${STREAM_PATH_PREFIX}${address}/${path.split(DIRECTORY_SEPARATOR).map(encodeURIComponent).join(DIRECTORY_SEPARATOR)}`;
}

/** Attributes whose URL values a website page may use to link or embed. */
const LINK_ATTRIBUTE = /(\s(?:href|src|poster|data|action)\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/giu;
/** A stylesheet's `url(/…)` or `@import "/…"`, written from the site's root. */
const ROOT_STYLE_URL = /(url\(\s*["']?|@import\s+["'])\/(?!\/)/giu;

/**
 * Make a website page's links work from where the extension serves it. A
 * link written from the site's root, such as `/style.css`, would name a path
 * of the extension, so it is moved under the site's own path; `ant://` links
 * and embeds are pointed at the extension, since a page runs no script that
 * could. Relative links need nothing: the page is served under its own path.
 * Inline styles and `<style>` blocks get the stylesheet treatment.
 */
export function rewriteSitePage(html: string, address: string): string {
  const linked = html.replace(LINK_ATTRIBUTE, (match, prefix: string, double?: string, single?: string, bare?: string) => {
    const value = double ?? single ?? bare ?? "";
    const target = siteLinkTarget(value, address);
    if (target === undefined) return match;
    const quote = single !== undefined ? "'" : '"';
    return `${prefix}${quote}${target}${quote}`;
  });
  return rewriteSiteStylesheet(linked, address);
}

/** Move a website stylesheet's root-relative URLs under the site's own path. */
export function rewriteSiteStylesheet(css: string, address: string): string {
  return css.replace(ROOT_STYLE_URL, `$1${STREAM_PATH_PREFIX}${address}/`);
}

function siteLinkTarget(value: string, address: string): string | undefined {
  if (value.startsWith("/") && !value.startsWith("//")) return `${STREAM_PATH_PREFIX}${address}${value}`;
  if (!isAntLink(value)) return undefined;
  const site = parseSiteBody(value.replace(/^autonomi:/iu, "ant:").slice(ANT_LINK_PREFIX.length));
  if (site) return `${STREAM_PATH_PREFIX}${site.address}/${site.path}`;
  const source = parseSource(value);
  return source ? streamPath(source) : undefined;
}
