import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PublicFileReader } from "@withautonomi/ant-browser-sdk";
import { askHost } from "../src/background/offscreen.js";
import { handleStreamFetch, rangeStream } from "../src/background/stream.js";
import { FileReads } from "../src/offscreen/reads.js";

vi.hoisted(() => vi.stubGlobal("self", { location: { origin: "https://extension.test" } }));
vi.mock("../src/background/offscreen.js", () => ({ askHost: vi.fn() }));

const source = { link: "ant://" + "a".repeat(64) };
const read = vi.mocked(askHost);
beforeEach(() => read.mockReset());

describe("media response ranges", () => {
  it("passes the player to every HTTP pull so reconnects can rebind the page", async () => {
    read.mockResolvedValueOnce({ name: "video.mp4", contentType: "video/mp4", size: 3, networkId: "opened" })
      .mockResolvedValueOnce(Uint8Array.of(1)).mockResolvedValueOnce(Uint8Array.of(2));
    const request = new Request("https://extension.test/ant/" + "a".repeat(64), { headers: { Range: "bytes=1-2" } });
    const response = await handleStreamFetch(request, "playing");
    expect(response?.status).toBe(206);
    expect(response?.headers.get("Content-Range")).toBe("bytes 1-2/3");
    expect(new Uint8Array(await response!.arrayBuffer())).toEqual(Uint8Array.of(1, 2));
    expect(read.mock.calls.map(([request]) => request)).toMatchObject([
      { type: "open", page: "playing", playback: true },
      { type: "read", networkId: "opened", page: "playing", media: true, start: 1 },
      { type: "read", networkId: "opened", page: "playing", media: true, start: 2 },
    ]);
  });

  it("continues at the actual chunk end and stops at the inclusive HTTP bound", async () => {
    const start = 2 ** 32 + 11;
    read.mockResolvedValueOnce(Uint8Array.of(11, 12)).mockResolvedValueOnce(Uint8Array.of(13, 14, 15));
    const stream = rangeStream(source, start, start + 4, { media: true, background: false, networkId: "opened" });
    expect(new Uint8Array(await new Response(stream).arrayBuffer())).toEqual(Uint8Array.of(11, 12, 13, 14, 15));
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenNthCalledWith(1, expect.objectContaining({ start, length: 5, media: true }), expect.any(AbortSignal));
    expect(read).toHaveBeenNthCalledWith(2, expect.objectContaining({ start: start + 2, length: 3, media: true }), expect.any(AbortSignal));
  });

  it("withdraws the active host pull when a media response is discarded", async () => {
    read.mockImplementationOnce((_request, signal) => new Promise((_resolve, reject) => {
      signal!.addEventListener("abort", () => reject(signal!.reason));
    }));
    const response = rangeStream(source, 0, 4, { media: true, background: false, networkId: "opened" });
    await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
    const active = read.mock.calls[0]![1]!;
    expect(active.aborted).toBe(false);
    await response.cancel();
    expect(active.aborted).toBe(true);
    expect(read).toHaveBeenCalledOnce();
  });

  it.each([[true, 0], [true, 6], [false, 2]] as const)(
    "rejects invalid progress for media=%s and returned length=%i",
    async (media, length) => {
      read.mockResolvedValueOnce(new Uint8Array(length));
      const stream = rangeStream(source, 50, 54, { media, background: !media, networkId: "opened" });
      await expect(new Response(stream).arrayBuffer()).rejects.toThrow(/Read .* bytes/);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );

  it("delegates independent playback pulls to the SDK without truncating an exact download", async () => {
    const raw = {
      read: vi.fn(async () => Uint8Array.of(0, 1, 2)),
      readMediaBlock: vi.fn(async () => Uint8Array.of(0)),
    };
    const ranges = new FileReads(raw as unknown as PublicFileReader);
    const first = ranges.readMediaBlock(0, 3);
    const second = ranges.readMediaBlock(0, 3);
    const exact = ranges.read(0, 3);
    expect(await first).toHaveLength(1);
    expect(await second).toEqual(await first);
    expect(await exact).toHaveLength(3);
    expect(raw.readMediaBlock).toHaveBeenCalledTimes(2);
    expect(raw.read).toHaveBeenCalledTimes(1);
  });

  it("cancels just one SDK waiter when two players pull the same bytes", async () => {
    const readMediaBlock = vi.fn((_start, _length, { signal }) => new Promise<Uint8Array>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
    const ranges = new FileReads({ readMediaBlock, close: vi.fn() } as unknown as PublicFileReader);
    const player = new AbortController();
    const first = ranges.readMediaBlock(0, 2, player.signal);
    const second = ranges.readMediaBlock(0, 2);
    player.abort();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(readMediaBlock.mock.calls[0]![2].signal.aborted).toBe(true);
    expect(readMediaBlock.mock.calls[1]![2].signal.aborted).toBe(false);
    ranges.close();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });
  });
});
