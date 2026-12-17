import { afterEach, describe, expect, it, vi } from "vitest";
import { readBlob } from "../src/firefox/blob.js";
import { networkConsent } from "../src/firefox/consent.js";
import { siteSource } from "../src/firefox/site.js";
import { MAX_READ_BYTES } from "../src/shared/constants.js";
import { parseViewerHash, viewerPath } from "../src/shared/link.js";
import { searchRedirectRule } from "../src/shared/search-redirect.js";

const origin = "moz-extension://dae313cc-f862-434a-a7db-a56271fa3617";
const address = "a".repeat(64);
const link = `ant://${address}`;

describe("Firefox navigation", () => {
  it("keeps the selected entry when a file list requests a download", () => {
    const source = { link, entry: "photos/dog #2.jpg" };
    const url = new URL(viewerPath(source, { download: true }), origin);
    expect(url.pathname).toBe("/viewer.html");
    expect(url.searchParams.get("download")).toBe("1");
    expect(parseViewerHash(url.hash)).toEqual(source);
  });

  it("routes Firefox searches to the viewer and Chromium searches to the stream handler", () => {
    const redirect = searchRedirectRule(origin).action.redirect?.regexSubstitution;
    expect(redirect).toBe(`${origin}/viewer.html#ant://\\1`);
    const url = new URL(redirect!.replace("\\1", "wUFO-_x%2B%2F8%3D%23b.png"));
    expect(parseViewerHash(url.hash)).toEqual({ link: "ant://wUFO-_x+/8=", entry: "b.png" });
    const chromium = "chrome-extension://example";
    expect(searchRedirectRule(chromium).action.redirect?.regexSubstitution).toBe(`${chromium}/ant/\\1`);
  });

  it("resolves paths from the page or stylesheet and keeps explicit ant links", () => {
    expect(siteSource(address, "guide/", "../logo.svg")).toEqual({ link: `${link}/logo.svg` });
    expect(siteSource(address, "css/style.css", "fonts/a%20b.woff2?v=1")).toEqual({ link: `${link}/css/fonts/a b.woff2` });
    const page = siteSource(address, "guide/", "./About%20Us.html");
    expect(parseViewerHash(new URL(viewerPath(page), origin).hash)).toEqual({ link: `${link}/guide/About Us.html` });
    expect(siteSource(address, "guide/", "/images/cat.jpg")).toEqual({ link: `${link}/images/cat.jpg` });
    const other = `ant://${"b".repeat(64)}`;
    expect(siteSource(address, "", other)).toEqual({ link: other });
  });

  it("leaves external URLs, fragments and malformed escapes alone", () => {
    for (const value of ["https://example.org/a", "//example.org/a", "#part", "data:image/png,abc", "%zz", "javascript:void(0)"]) {
      expect(siteSource(address, "index.html", value)).toBeUndefined();
    }
  });
});

describe("Firefox file reads", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("reads consecutive SDK-sized blocks, reports progress and preserves binary data", async () => {
    const source = { link };
    const size = MAX_READ_BYTES + 2;
    const sendMessage = vi.fn()
      .mockResolvedValueOnce({ ok: true, value: new Uint8Array(MAX_READ_BYTES).fill(42) })
      .mockResolvedValueOnce({ ok: true, value: Uint8Array.of(0, 255) });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    const progress: number[] = [];
    const blob = await readBlob(source, { size, networkId: "opened" }, (bytes) => progress.push(bytes));
    expect(progress).toEqual([MAX_READ_BYTES, size]);
    expect(blob.size).toBe(size);
    expect(new Uint8Array(await blob.slice(-3).arrayBuffer())).toEqual(Uint8Array.of(42, 0, 255));
    expect(sendMessage).toHaveBeenLastCalledWith({
      target: "background",
      request: { type: "read", source, start: MAX_READ_BYTES, length: 2, networkId: "opened", background: true },
    });
  });

  it("never returns a partial file and does not request empty ranges", async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ok: true, value: new Uint8Array(1) });
    vi.stubGlobal("chrome", { runtime: { sendMessage } });
    expect((await readBlob({ link }, { size: 0, networkId: "opened" })).size).toBe(0);
    expect(sendMessage).not.toHaveBeenCalled();
    await expect(readBlob({ link }, { size: 2, networkId: "opened" })).rejects.toThrow("Received 1 bytes at 0, expected 2");
  });
});

describe("Firefox network consent", () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [{}, undefined, "pending"],
    [{}, "true", "pending"],
    [{}, false, "declined"],
    [{}, true, "accepted"],
    [{ data_collection: ["browsingActivity"] }, undefined, "native"],
    [{ data_collection: ["browsingActivity"] }, false, "declined"],
    [{ data_collection: [] }, true, "blocked"],
  ] as const)("checks browser permissions %j and stored choice %j", async (permissions, choice, expected) => {
    vi.stubGlobal("chrome", {
      permissions: { getAll: async () => permissions },
      storage: { local: { get: async () => ({ firefoxNetworkConsent: choice }) } },
    });
    expect(await networkConsent()).toBe(expected);
  });
});
