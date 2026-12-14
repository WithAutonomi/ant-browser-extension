import { describe, expect, it } from "vitest";
import { parseStreamUrl, type AntSource } from "../src/shared/link.js";
import { SEARCH_REDIRECT_PATTERN } from "../src/shared/search-redirect.js";

const ADDRESS = "134e4537ad1b2e29f0dc48f8e025a560989e91055ebf1c66bca2208ca8bba889";
// declarativeNetRequest matches case-insensitively by default.
const pattern = new RegExp(SEARCH_REDIRECT_PATTERN, "i");

const ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

/** The file URL the redirect rule's substitution produces for a URL. */
function redirected(url: string): string | undefined {
  const match = pattern.exec(url);
  if (!match) return undefined;
  // declarativeNetRequest keeps any part of the URL the pattern did not match.
  return `${ORIGIN}/ant/${match[1]}${url.slice(match.index + match[0].length)}`;
}

/** What the service worker reads from that file URL. */
function sourceOf(url: string | undefined): AntSource | undefined {
  return url ? parseStreamUrl(new URL(url))?.source : undefined;
}

describe("search redirect", () => {
  it("catches an ant:// link searched on common engines", () => {
    const encoded = `ant%3A%2F%2F${ADDRESS}`;
    for (const url of [
      `https://www.google.com/search?q=${encoded}&oq=${encoded}&sourceid=chrome&ie=UTF-8`,
      `https://www.bing.com/search?form=QBLH&q=${encoded}`,
      `https://duckduckgo.com/?q=${encoded}&t=h_`,
      `https://search.yahoo.com/search?p=${encoded}`,
      `https://www.startpage.com/do/search?query=${encoded}`,
      `https://yandex.com/search/?text=${encoded}`,
    ]) {
      const target = redirected(url);
      expect(target, url).toBe(`${ORIGIN}/ant/${ADDRESS}`);
      expect(sourceOf(target), url).toEqual({ link: `ant://${ADDRESS}` });
    }
  });

  it("redirects legacy address searches", () => {
    expect(redirected(`https://example.com/?q=autonomi%3A%2F%2F${ADDRESS}`)).toBe(`${ORIGIN}/ant/${ADDRESS}`);
  });

  it("carries base64 links and entries through", () => {
    const url = "https://www.google.com/search?q=ANT%3A%2F%2FwUFO-_x%2B%2F8%3D%23b.png&ie=UTF-8";
    expect(sourceOf(redirected(url))).toEqual({ link: "ant://wUFO-_x+/8=", entry: "b.png" });
  });

  it("ignores searches that merely mention ant://", () => {
    expect(redirected(`https://www.google.com/search?q=what+is+ant%3A%2F%2F${ADDRESS}`)).toBeUndefined();
    expect(redirected(`https://www.google.com/search?q=ants`)).toBeUndefined();
    expect(redirected(`https://example.com/page#q=ant%3A%2F%2F${ADDRESS}`)).toBeUndefined();
  });
});
