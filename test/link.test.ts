import { describe, expect, it } from "vitest";
import {
  formatSource,
  inlineManifestBytes,
  isAntLink,
  isRetiredManifestLink,
  parseSource,
  parseStreamUrl,
  parseViewerHash,
  rawDataMapBytes,
  sourceKey,
  streamPath,
  viewerPath,
} from "../src/shared/link.js";

const ADDRESS = "134e4537ad1b2e29f0dc48f8e025a560989e91055ebf1c66bca2208ca8bba889";
/** A manifest written as the link: the base64url of its bytes. */
const MANIFEST = "ant://wUFOVAGCpG5hbWWkZGVtb6dlbnRyaWVzkoKkcGF0aKViLnBuZ6Zzb3VyY2WBplB1YmxpY4GnYWRkcmVzc8Qg-OAl_x";
const ORIGIN = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";

describe("parseSource", () => {
  it("normalizes legacy links and removes daemon filename hints", () => {
    const link = `Autonomi://${ADDRESS}`;
    expect(isAntLink(link)).toBe(true);
    for (const input of [link, encodeURIComponent(link), link + "?name=photo&filetype=jpg", link + "&name=photo"]) {
      expect(parseSource(input)).toEqual({ link: `ant://${ADDRESS}` });
    }
    expect(isAntLink("autonomix://example")).toBe(false);
  });

  it("accepts ant:// links in any case and bare addresses", () => {
    expect(parseSource(`ant://${ADDRESS}`)).toEqual({ link: `ant://${ADDRESS}` });
    expect(parseSource(`  ANT://${ADDRESS}  `)).toEqual({ link: `ant://${ADDRESS}` });
    expect(parseSource(ADDRESS)).toEqual({ link: `ant://${ADDRESS}` });
    expect(parseSource(MANIFEST.slice("ant://".length))).toEqual({ link: MANIFEST });
  });

  it("decodes links carried percent-encoded in another URL", () => {
    expect(parseSource(`ant%3A%2F%2F${ADDRESS}`)).toEqual({ link: `ant://${ADDRESS}` });
    expect(parseSource(MANIFEST.replace("ant://", "ant%3A%2F%2F"))).toEqual({ link: MANIFEST });
  });

  it("drops a trailing slash and reads a fragment as the manifest entry", () => {
    expect(parseSource(`ant://${ADDRESS}/`)).toEqual({ link: `ant://${ADDRESS}` });
    expect(parseSource(`${MANIFEST}#photos/a%20cat.jpg`)).toEqual({ link: MANIFEST, entry: "photos/a cat.jpg" });
  });

  it("rejects other text", () => {
    expect(parseSource("https://example.com")).toBeUndefined();
    expect(parseSource("cats")).toBeUndefined();
    expect(parseSource("ant://")).toBeUndefined();
    expect(parseSource("ant://abc def")).toBeUndefined();
  });

  it("no longer accepts ant://manifest/ links, and says which they are", () => {
    const retired = MANIFEST.replace("ant://", "ant://manifest/");
    expect(parseSource(retired)).toBeUndefined();
    expect(parseSource(`${retired}#b.png`)).toBeUndefined();
    expect(parseSource(retired.slice("ant://".length))).toBeUndefined();
    expect(parseSource(retired.replace("manifest/", "Manifest%2F"))).toBeUndefined();
    expect(isRetiredManifestLink(retired)).toBe(true);
    expect(isRetiredManifestLink(encodeURIComponent(retired))).toBe(true);
    expect(isRetiredManifestLink(MANIFEST)).toBe(false);
    expect(isRetiredManifestLink(`ant://${ADDRESS}/manifest/a.txt`)).toBe(false);
  });

  it("recognises links by scheme only", () => {
    expect(isAntLink(" ant://x")).toBe(true);
    expect(isAntLink("https://ant.example")).toBe(false);
  });
});

describe("raw DataMap links", () => {
  it("decodes hex longer than an address", () => {
    expect(rawDataMapBytes(`ant://${"ab".repeat(40)}`)).toEqual(new Uint8Array(40).fill(0xab));
  });

  it("leaves addresses, odd lengths, and manifests alone", () => {
    expect(rawDataMapBytes(`ant://${ADDRESS}`)).toBeUndefined();
    expect(rawDataMapBytes(`ant://${"a".repeat(81)}`)).toBeUndefined();
    expect(rawDataMapBytes(MANIFEST)).toBeUndefined();
  });

  it("decodes base64 in either alphabet, padded or not", () => {
    // 50 bytes that need both of the digits the two alphabets disagree on.
    const bytes = Uint8Array.from({ length: 50 }, (_, index) => (index % 2 === 0 ? 0xfb : 0xff));
    const standard = btoa(String.fromCharCode(...bytes));
    const urlSafe = standard.replace(/\+/gu, "-").replace(/\//gu, "_");
    expect(standard).toMatch(/[+/].*=$/u);
    for (const body of [standard, standard.replace(/=+$/u, ""), urlSafe, urlSafe.replace(/=+$/u, "")]) {
      expect(rawDataMapBytes(`ant://${body}`)).toEqual(bytes);
    }
  });

  it("does not take a site path or a short body for base64", () => {
    expect(rawDataMapBytes(`ant://${ADDRESS}/guide`)).toBeUndefined();
    expect(rawDataMapBytes("ant://hello")).toBeUndefined();
    expect(rawDataMapBytes(`ant://${"A".repeat(70)}.jpg`)).toBeUndefined();
  });
});

describe("a manifest written as the whole link", () => {
  // The manifest magic, then bytes that need both of the digits the two alphabets disagree on.
  const bytes = Uint8Array.from([0xc1, 0x41, 0x4e, 0x54, 0x01, ...Array.from({ length: 60 }, (_, index) => (index % 2 === 0 ? 0xfb : 0xff))]);
  const standard = btoa(String.fromCharCode(...bytes));
  const payload = standard.replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/u, "");

  it("gives the manifest's bytes, from either alphabet or hex", () => {
    expect(standard).toMatch(/[+/].*=$/u);
    expect(inlineManifestBytes(`ant://${payload}`)).toEqual(bytes);
    expect(inlineManifestBytes(`ant://${standard}`)).toEqual(bytes);
    expect(inlineManifestBytes(`ant://${[...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")}`)).toEqual(bytes);
  });

  it("is not a DataMap, and a DataMap is not a manifest", () => {
    expect(rawDataMapBytes(`ant://${payload}`)).toBeUndefined();
    expect(inlineManifestBytes(`ant://${"ab".repeat(40)}`)).toBeUndefined();
    expect(inlineManifestBytes(`ant://${ADDRESS}`)).toBeUndefined();
  });
});

describe("trailing slashes", () => {
  it("are dropped from addresses, site paths and hex", () => {
    expect(parseSource(`ant://${ADDRESS}/`)).toEqual({ link: `ant://${ADDRESS}` });
    expect(parseSource(`ant://${ADDRESS}/guide/`)).toEqual({ link: `ant://${ADDRESS}/guide` });
    expect(parseSource(`ant://${"ab".repeat(40)}/`)).toEqual({ link: `ant://${"ab".repeat(40)}` });
    expect(parseSource(`${MANIFEST}/`)).toEqual({ link: MANIFEST });
  });

  it("are kept where they are a digit of standard base64", () => {
    const body = `${"Qk".repeat(40)}+/8/`;
    expect(parseSource(`ant://${body}`)).toEqual({ link: `ant://${body}` });
  });
});

describe("stream and viewer URLs", () => {
  it("round-trips a source through its stream URL", () => {
    const source = { link: MANIFEST, entry: "videos/clip one.mp4" };
    const url = new URL(streamPath(source, { download: true }), ORIGIN);
    expect(url.pathname.startsWith("/ant/")).toBe(true);
    expect(parseStreamUrl(url)).toEqual({ source, download: true });
    expect(parseStreamUrl(new URL(streamPath({ link: `ant://${ADDRESS}` }), ORIGIN))).toEqual({
      source: { link: `ant://${ADDRESS}` },
      download: false,
    });
  });

  it("ignores other extension paths", () => {
    expect(parseStreamUrl(new URL("/viewer.html", ORIGIN))).toBeUndefined();
  });

  it("round-trips a source through the viewer fragment", () => {
    const source = { link: MANIFEST, entry: "b.png" };
    const url = new URL(viewerPath(source), ORIGIN);
    expect(parseViewerHash(url.hash)).toEqual(source);
    expect(parseViewerHash("")).toBeUndefined();
  });

  it("reads the viewer fragment a search redirect produces", () => {
    expect(parseViewerHash(`#${MANIFEST.replace("ant://", "ant%3A%2F%2F")}`)).toEqual({ link: MANIFEST });
  });

  it("formats and keys sources by entry", () => {
    expect(formatSource({ link: MANIFEST, entry: "a b.txt" })).toBe(`${MANIFEST}#a%20b.txt`);
    expect(sourceKey({ link: MANIFEST })).not.toBe(sourceKey({ link: MANIFEST, entry: "a" }));
  });
});
