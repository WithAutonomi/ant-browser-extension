import { SDK_LIMITS } from "@withautonomi/ant-browser-sdk";
import { describe, expect, it } from "vitest";
import { MAX_READ_BYTES, MEDIA_PRIME_HEAD_BYTES, MEDIA_PRIME_TAIL_BYTES, STREAM_BLOCK_BYTES } from "../src/shared/constants.js";
import {
  DEFAULT_SETTINGS,
  MAX_PAGE_RESOURCE_BYTES,
  MIN_PAGE_RESOURCE_BYTES,
  normalizeSettings,
} from "../src/shared/settings.js";

describe("settings", () => {
  it("keeps the previous inline loading choice until a new preference is saved", () => {
    expect(normalizeSettings({ autoFetchInline: false }).pageResources).toBe(false);
    expect(normalizeSettings({ autoFetchInline: false, pageResources: true }).pageResources).toBe(true);
  });

  it("fills defaults and clamps the page-resource limit", () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ maxPageResourceBytes: 1 }).maxPageResourceBytes).toBe(MIN_PAGE_RESOURCE_BYTES);
    expect(normalizeSettings({ maxPageResourceBytes: Number.MAX_SAFE_INTEGER }).maxPageResourceBytes).toBe(
      MAX_PAGE_RESOURCE_BYTES,
    );
    expect(normalizeSettings({ bootstrapMultiaddr: "  /ip4/1.2.3.4  " }).bootstrapMultiaddr).toBe("/ip4/1.2.3.4");
  });
});

describe("limits", () => {
  it("match the SDK the extension bundles", () => {
    expect(MAX_READ_BYTES).toBe(SDK_LIMITS.maxRangeBytes);
    expect(STREAM_BLOCK_BYTES).toBeLessThanOrEqual(SDK_LIMITS.maxRangeBytes);
    const limits = SDK_LIMITS as unknown as Record<string, number | undefined>;
    if (limits.mediaPrimeHeadBytes !== undefined) expect(MEDIA_PRIME_HEAD_BYTES).toBe(limits.mediaPrimeHeadBytes);
    if (limits.mediaPrimeTailBytes !== undefined) expect(MEDIA_PRIME_TAIL_BYTES).toBe(limits.mediaPrimeTailBytes);
  });
});
