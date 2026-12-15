import { afterEach, expect, it, vi } from "vitest";
import { SiteFiles, SITE_FILE_LIFETIME_MS } from "../src/offscreen/site-files.js";

afterEach(() => vi.useRealTimers());

it("reuses a verified site file across the sandbox navigation, isolated by address, entry and lifetime", async () => {
  vi.useFakeTimers();
  const files = new SiteFiles();
  const load = vi.fn(async () => new Uint8Array([1, 2]));
  const read = (key: string) => files.read(key, 2, 0, 2, load);
  const bytes = await read("a/index.html");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(await read("a/index.html")).toEqual(bytes);
  expect(load).toHaveBeenCalledOnce();
  await read("b/index.html");
  await read("a/app.js");
  expect(load).toHaveBeenCalledTimes(3);
  await vi.advanceTimersByTimeAsync(SITE_FILE_LIFETIME_MS);
  files.sweep();
  await read("a/index.html");
  expect(load).toHaveBeenCalledTimes(4);
});

it("does not keep failed, incomplete, partial or large site reads", async () => {
  const files = new SiteFiles();
  const load = vi.fn(async () => new Uint8Array(2))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(new Uint8Array(1));
  await expect(files.read("page", 2, 0, 2, load)).rejects.toThrow("offline");
  await files.read("page", 2, 0, 2, load);
  await files.read("page", 2, 0, 2, load);
  await files.read("page", 2, 1, 1, load);
  expect(load).toHaveBeenCalledTimes(4);
  const large = vi.fn(async () => new Uint8Array(300_000));
  for (let n = 0; n < 2; n++) await files.read("video", 300_000, 0, 300_000, large);
  expect(large).toHaveBeenCalledTimes(2);
});

it("evicts the oldest entry at the memory bound", async () => {
  const files = new SiteFiles();
  const load = vi.fn(async () => new Uint8Array(1));
  for (let i = 0; i <= 16; i++) await files.read(String(i), 1, 0, 1, load);
  await files.read("16", 1, 0, 1, load);
  await files.read("0", 1, 0, 1, load);
  expect(load).toHaveBeenCalledTimes(18);
});
