import { afterEach, expect, it, vi } from "vitest";
import type { PublicFileReader } from "@withautonomi/ant-browser-sdk";
import { askHost } from "../src/background/offscreen.js";
import { FileReads } from "../src/offscreen/reads.js";
import type { HostRequest } from "../src/shared/protocol.js";

const { hostRead } = vi.hoisted(() => ({ hostRead: vi.fn() }));
vi.mock("../src/offscreen/host.js", () => ({
  AntHost: class {
    read = hostRead;
    recover = (operation: () => Promise<unknown>) => operation();
  },
}));

afterEach(() => vi.unstubAllGlobals());

it("withdraws only the abandoned player through the offscreen message channel", async () => {
  let receive!: (message: unknown, sender: unknown, reply: (value: unknown) => void) => void;
  const messages: HostRequest[] = [];
  const page = {};
  vi.stubGlobal("window", Object.assign(page, { top: page }));
  vi.stubGlobal("chrome", { runtime: {
    ContextType: { OFFSCREEN_DOCUMENT: "OFFSCREEN_DOCUMENT" },
    getContexts: async () => [{}],
    getURL: (path: string) => path,
    onMessage: { addListener: (listener: typeof receive) => { receive = listener; } },
    sendMessage: (message: { request: HostRequest }) => new Promise(resolve => {
      messages.push(message.request);
      receive(message, {}, resolve);
    }),
  } });
  await import("../src/offscreen/main.js");
  const calls: { signal: AbortSignal; finish: () => void }[] = [];
  const reader = new FileReads({
    primePlayback: async () => {},
    close: vi.fn(),
    readMediaBlock: (_start: number, _length: number, { signal }: { signal: AbortSignal }) =>
      new Promise<Uint8Array>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
        calls.push({ signal, finish: () => resolve(Uint8Array.of(42)) });
      }),
  } as unknown as PublicFileReader);
  hostRead.mockImplementation((_source, start, length, { signal }) => reader.readMediaBlock(start, length, signal));
  const read = { type: "read", source: { link: "ant://" + "a".repeat(64) }, start: 0, length: 1, media: true } as const;
  const a = new AbortController();
  const b = new AbortController();
  const first = askHost(read, a.signal);
  const second = askHost(read, b.signal);
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  a.abort();
  await expect(first).rejects.toThrow(/abort/i);
  expect(calls[0]!.signal.aborted).toBe(true);
  expect(calls[1]!.signal.aborted).toBe(false);
  calls[1]!.finish();
  expect(await second).toEqual(Uint8Array.of(42));
  b.abort();
  expect(messages.map(m => m.type)).toEqual(["read", "read", "cancel-media"]);
  await expect(askHost(read, a.signal)).rejects.toThrow(/abort/i);
  expect(messages).toHaveLength(3);
  reader.close();
});
