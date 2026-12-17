import { afterEach, expect, it, vi } from "vitest";
import type { PublicFileReader } from "@withautonomi/ant-browser-sdk";
import { askHost } from "../src/background/offscreen.js";
import { FileReads, READ_LIMIT_MS } from "../src/offscreen/reads.js";
import { sendRequest } from "../src/shared/messaging.js";
import type { HostRequest } from "../src/shared/protocol.js";

const { hostRead } = vi.hoisted(() => ({ hostRead: vi.fn() }));
vi.mock("../src/offscreen/host.js", () => ({
  AntHost: class {
    read = hostRead;
    recover = (operation: () => Promise<unknown>) => operation();
  },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
  hostRead.mockReset();
});

const read = {
  type: "read", source: { link: "ant://" + "a".repeat(64) }, start: 0, length: 1, media: true, page: "player",
} as const;

async function installHost() {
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
  return messages;
}

it("withdraws only the abandoned player through the offscreen message channel", async () => {
  const messages = await installHost();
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
  const a = new AbortController();
  const b = new AbortController();
  const first = askHost(read, a.signal);
  const second = askHost(read, b.signal);
  await vi.waitFor(() => expect(calls).toHaveLength(2));
  expect(hostRead.mock.calls[0]![3].page).toBe("player");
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

it.each(["cancel", "timeout"])("releases the media ID on %s even if the SDK call stays pending", async (reason) => {
  vi.useFakeTimers();
  await installHost();
  hostRead.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(Uint8Array.of(7));
  const request = { ...read, readId: "stalled" };
  const pull = sendRequest("offscreen", request);
  const signal = hostRead.mock.calls[0]![3].signal as AbortSignal;
  const failed = expect(pull).rejects.toThrow(reason === "cancel" ? /abort/i : /timed out/i);
  if (reason === "cancel") await sendRequest("offscreen", { type: "cancel-media", readId: request.readId });
  else await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
  await failed;
  expect(signal.aborted).toBe(true);
  await expect(sendRequest("offscreen", request)).resolves.toEqual(Uint8Array.of(7));
  expect(vi.getTimerCount()).toBe(0);
});
