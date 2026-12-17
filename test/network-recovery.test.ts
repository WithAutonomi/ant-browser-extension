import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutonomiClient, type PublicFileReader } from "@withautonomi/ant-browser-sdk";
import { siteNetworkToken } from "../src/shared/connection.js";
import { siteReadTimeoutMs } from "../src/shared/site-domain.js";
import { waitForRead } from "../src/shared/read-timeout.js";
import { createHostHandler } from "../src/offscreen/requests.js";
import { AntHost } from "../src/offscreen/host.js";
import { FileReads, READ_LIMIT_MS } from "../src/offscreen/reads.js";
import { ReadScheduler } from "../src/offscreen/scheduler.js";
import {
  BLOCK_TIMEOUT_MS,
  LARGE_FILE_BYTES,
  MAX_BACKGROUND_READS,
  MAX_OPEN_READERS,
  READER_LINGER_MS,
  READER_SWEEP_INTERVAL_MS,
  SITE_QUESTION_TIMEOUT_MS,
} from "../src/shared/constants.js";

function failure(code: string) {
  return Object.assign(new Error(code), { code });
}

function client() {
  return { connection: { bootstrap: {} }, close: vi.fn() } as unknown as AutonomiClient;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path } });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("connection recovery", () => {
  it("refuses a stale viewer request when the bootstrap changes in transit", async () => {
    const connect = vi.spyOn(AutonomiClient, "connect");
    const host = new AntHost();
    host.configure({ bootstrapMultiaddr: "custom-b", stayConnected: false });
    for (const expectedBootstrap of ["", "custom-a"]) {
      await expect(host.describe("ant://" + "a".repeat(64), { stored: true, expectedBootstrap }))
        .rejects.toThrow("Network settings changed");
    }
    expect(connect).not.toHaveBeenCalled();
  });

  it("reconnects a closed keepalive client even without a new request", async () => {
    const previous = Object.assign(client(), { closed: false });
    const connect = vi.spyOn(AutonomiClient, "connect")
      .mockResolvedValueOnce(previous).mockResolvedValue(client());
    const host = new AntHost();
    host.configure({ bootstrapMultiaddr: "", stayConnected: true });
    await host.connect();
    previous.closed = true;
    await vi.advanceTimersByTimeAsync(READER_SWEEP_INTERVAL_MS);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(host.status().state).toBe("connected");
    await vi.advanceTimersByTimeAsync(READER_SWEEP_INTERVAL_MS);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("resumes concurrent requests through one reconnect", async () => {
    const connect = vi.spyOn(AutonomiClient, "connect")
      .mockRejectedValueOnce(failure("CONNECTION_FAILED"))
      .mockResolvedValue(client());
    const host = new AntHost();
    const waiting = Promise.all([host.connect(), host.connect()]);
    await vi.advanceTimersByTimeAsync(999);
    expect(host.status().state).toBe("connecting");
    expect(connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect((await waiting).map(({ state }) => state)).toEqual(["connected", "connected"]);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("bounds retries and allows a later fresh connection", async () => {
    const connect = vi.spyOn(AutonomiClient, "connect").mockRejectedValue(failure("CONNECTION_FAILED"));
    const host = new AntHost();
    const failed = expect(host.connect()).rejects.toThrow("CONNECTION_FAILED");
    await vi.advanceTimersByTimeAsync(5000);
    await failed;
    expect(connect).toHaveBeenCalledTimes(3);
    expect(host.status().state).toBe("failed");
    connect.mockResolvedValue(client());
    expect((await host.connect()).state).toBe("connected");
  });

  it.each(["NETWORK_MISMATCH", "INVALID_SOURCE", "INITIALIZATION_FAILED"])("does not retry %s", async (code) => {
    const connect = vi.spyOn(AutonomiClient, "connect").mockRejectedValue(failure(code));
    await expect(new AntHost().connect()).rejects.toThrow(code);
    expect(connect).toHaveBeenCalledTimes(1);
  });

  it("discards a late connection after switching networks", async () => {
    let finish!: (value: AutonomiClient) => void;
    const stale = client();
    vi.spyOn(AutonomiClient, "connect")
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValue(client());
    const host = new AntHost();
    const first = host.connect();
    host.configure({ bootstrapMultiaddr: "custom", stayConnected: true });
    await host.connect();
    finish(stale);
    await expect(first).rejects.toThrow("Network settings changed");
    expect(stale.close).toHaveBeenCalledOnce();
    expect(host.status()).toMatchObject({ state: "connected", network: "custom" });
  });

  it("reconnects a closed client only once without replaying lookup failures", async () => {
    const host = new AntHost();
    const connect = vi.spyOn(AutonomiClient, "connect").mockResolvedValue(client());
    await host.connect();
    const request = vi.fn().mockRejectedValueOnce(failure("CLIENT_CLOSED")).mockImplementation(() => host.connect());
    await host.recover(request);
    expect(connect).toHaveBeenCalledTimes(2);
    request.mockRejectedValue(failure("LOOKUP_FAILED"));
    await expect(host.recover(request)).rejects.toThrow("LOOKUP_FAILED");
    expect(request).toHaveBeenCalledTimes(3);
  });
});

describe("outstanding SDK reads", () => {
  it("shares queued and active work beyond a stream timeout, then releases the range", async () => {
    let finish!: (value: Uint8Array) => void;
    const read = vi.fn(() => new Promise<Uint8Array>((resolve) => { finish = resolve; }));
    const ranges = new FileReads({ read, size: 20 } as unknown as PublicFileReader);
    const first = ranges.read(5, 5, new ReadScheduler(1, 100));
    const joined = ranges.read(5, 5);
    const timedOut = expect(waitForRead(first, BLOCK_TIMEOUT_MS)).rejects.toThrow("Timed out");
    await vi.advanceTimersByTimeAsync(BLOCK_TIMEOUT_MS);
    await timedOut;
    const second = ranges.read(5, 5);
    expect(read).toHaveBeenCalledOnce();
    finish(new Uint8Array(5));
    expect(await second).toHaveLength(5);
    expect(await joined).toHaveLength(5);
    const fresh = ranges.read(5, 5);
    expect(read).toHaveBeenCalledTimes(2);
    finish(new Uint8Array(5));
    await fresh;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("lets a player promote a queued download range without a duplicate SDK read", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let release!: () => void;
    const busy = scheduler.run(1, () => new Promise<void>((resolve) => { release = resolve; }));
    await Promise.resolve();
    const read = vi.fn().mockResolvedValue(new Uint8Array([42]));
    const ranges = new FileReads({ read, size: 200 } as unknown as PublicFileReader);
    const download = ranges.read(5, 1, scheduler);
    expect(scheduler.waiting).toBe(1);
    const player = ranges.read(5, 1);
    expect(player).not.toBe(download);
    expect(scheduler.waiting).toBe(0);
    expect(await player).toEqual(new Uint8Array([42]));
    expect(await download).toEqual(new Uint8Array([42]));
    expect(scheduler.active).toBe(1);
    release();
    await busy;
    expect(scheduler.active).toBe(0);
    expect(read).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops a cancelled stream's timer while another consumer waits", async () => {
    const cancel = new AbortController();
    let finish!: (value: number) => void;
    const reading = new Promise<number>((resolve) => { finish = resolve; });
    const waiting = waitForRead(reading, BLOCK_TIMEOUT_MS, cancel.signal);
    cancel.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    expect(vi.getTimerCount()).toBe(0);
    finish(42);
    expect(await reading).toBe(42);
  });

  it("removes a closed reader from the scheduler before it can start a queued read", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let release!: () => void;
    const busy = scheduler.run(1, () => new Promise<void>((resolve) => { release = resolve; }));
    await Promise.resolve();
    const reader = { read: vi.fn(), close: vi.fn(), size: 20 };
    const ranges = new FileReads(reader as unknown as PublicFileReader);
    const queued = ranges.read(5, 5, scheduler);
    expect(scheduler.waiting).toBe(1);
    ranges.close();
    await expect(queued).rejects.toMatchObject({ name: "AbortError" });
    expect(scheduler.waiting).toBe(0);
    release();
    await busy;
    expect(reader.read).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("allows a slow record to finish on a new sandbox worker within the shared read budget", async () => {
    const bytes = new Promise<number>((resolve) => setTimeout(() => resolve(330), 129_465));
    const legacy = expect(waitForRead(bytes, siteReadTimeoutMs())).rejects.toThrow("Timed out");
    const modern = waitForRead(bytes, siteReadTimeoutMs(SITE_QUESTION_TIMEOUT_MS));
    await vi.advanceTimersByTimeAsync(130_000);
    await legacy;
    expect(await modern).toBe(330);
    expect(siteReadTimeoutMs(SITE_QUESTION_TIMEOUT_MS)).toBeLessThan(SITE_QUESTION_TIMEOUT_MS);
    expect(siteReadTimeoutMs(Number.MAX_SAFE_INTEGER)).toBeLessThanOrEqual(BLOCK_TIMEOUT_MS);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("aborts timed-out SDK calls and releases their scheduler slots for fresh retries", async () => {
    expect(BLOCK_TIMEOUT_MS).toBeLessThan(READ_LIMIT_MS);
    const scheduler = new ReadScheduler(MAX_BACKGROUND_READS, LARGE_FILE_BYTES);
    const finish: Array<() => void> = [];
    const read = vi.fn((start: number, _length: number, { signal }: { signal?: AbortSignal } = {}) =>
      new Promise<Uint8Array>((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
        finish.push(() => resolve(new Uint8Array([start])));
      }));
    const ranges = new FileReads({ size: 20, read } as unknown as PublicFileReader);
    const batch = () => Array.from({ length: MAX_BACKGROUND_READS }, (_, i) => ranges.read(i, 1, scheduler));
    const timeouts = batch().map((p) => expect(p).rejects.toThrow(/timed out/i));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await Promise.all(timeouts);
    expect(scheduler.active).toBe(0);
    for (const [, , options] of read.mock.calls) expect(options?.signal?.aborted).toBe(true);
    const retries = batch();
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2 * MAX_BACKGROUND_READS);
    finish.forEach((done) => done());
    expect(await Promise.all(retries)).toEqual(retries.map((_, i) => new Uint8Array([i])));
    expect(scheduler.active).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("withdraws an expired queued range and allows a fresh attempt", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let release!: () => void;
    const busy = scheduler.run(1, () => new Promise<void>((resolve) => { release = resolve; }));
    const read = vi.fn().mockResolvedValue(new Uint8Array([42]));
    const ranges = new FileReads({ size: 20, read } as unknown as PublicFileReader);
    const expired = expect(ranges.read(1, 1, scheduler)).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await expired;
    expect(scheduler.waiting).toBe(0);
    expect(read).not.toHaveBeenCalled();
    release();
    await busy;
    expect(await ranges.read(1, 1, scheduler)).toEqual(new Uint8Array([42]));
    expect(read).toHaveBeenCalledOnce();
  });

  it("rejects waiters on close without freeing a slot while the SDK is still draining", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let finish!: (value: Uint8Array) => void;
    const read = vi.fn(() => new Promise<Uint8Array>((resolve) => { finish = resolve; }));
    const reader = { read, size: 20, close: vi.fn() };
    const ranges = new FileReads(reader as unknown as PublicFileReader);
    const first = ranges.read(1, 2, scheduler);
    await vi.advanceTimersByTimeAsync(0);
    ranges.close();
    await expect(first).rejects.toMatchObject({ name: "AbortError" });
    expect(reader.close).toHaveBeenCalledOnce();
    expect(scheduler.active).toBe(1);
    finish(new Uint8Array(2));
    await vi.advanceTimersByTimeAsync(0);
    expect(scheduler.active).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("reader eviction", () => {
  // Inline DataMaps let these tests open the stub readers without loading WASM.
  const source = (id: number) => ({ link: "ant://" + id.toString(16).padStart(66, "0") });

  it("binds host requests across browser contexts and suppresses probes for whole files", async () => {
    const file = {
      name: "video.mp4", contentType: "video/mp4", size: 1, close: vi.fn(),
      read: vi.fn(async () => Uint8Array.of(7)), primePlayback: vi.fn(),
    };
    const openFile = vi.fn(async () => file);
    const connect = vi.spyOn(AutonomiClient, "connect").mockImplementation(async () => Object.assign(client(), { openFile }));
    const dispatch = createHostHandler(new AntHost());
    const { networkId } = await dispatch({ type: "open", source: source(0), playback: false, expectedBootstrap: "" });
    expect(file.primePlayback).not.toHaveBeenCalled();
    const block = { type: "read", source: source(0), start: 0, length: 1, background: true } as const;
    const siteNetwork = await siteNetworkToken(networkId, block.source.link);
    await expect(dispatch({ ...block, networkId })).resolves.toEqual(Uint8Array.of(7));
    await dispatch({ type: "configure", config: { bootstrapMultiaddr: "custom-b", stayConnected: false } });
    const stale = [
      { type: "describe", link: block.source.link, expectedBootstrap: "" },
      { type: "site", link: block.source.link, path: "", expectedBootstrap: "" },
      { type: "open", source: source(0), expectedBootstrap: "" },
      { type: "open", source: source(1), networkId },
      { ...block, networkId },
      { ...block, siteNetwork },
    ] as const;
    for (const request of stale) await expect(dispatch(request)).rejects.toThrow("Network settings changed");
    expect(connect).toHaveBeenCalledOnce();
    expect(file.read).toHaveBeenCalledOnce();
  });

  it("rejects later blocks from a response opened on a different network", async () => {
    const readMediaBlock = vi.fn(async () => Uint8Array.of(7));
    const openFile = vi.fn(async () => ({
      name: "video.mp4", contentType: "video/mp4", size: 2, readMediaBlock, close: vi.fn(),
    }));
    const connect = vi.spyOn(AutonomiClient, "connect").mockImplementation(async () => Object.assign(client(), { openFile }));
    const host = new AntHost();
    host.configure({ bootstrapMultiaddr: "custom-a", stayConnected: false });
    const { networkId } = await host.open(source(0), { detectType: false });
    const options = { background: false, media: true, networkId };
    expect(await host.read(source(0), 0, 2, options)).toEqual(Uint8Array.of(7));
    host.configure({ bootstrapMultiaddr: "custom-b", stayConnected: false });
    await expect(host.recover(() => host.read(source(0), 1, 1, options))).rejects.toThrow("Network settings changed");
    expect(readMediaBlock).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledOnce();
  });

  it("rejects a sandbox block from another site or a previous network", async () => {
    const read = vi.fn(async () => Uint8Array.of(7));
    const openFile = vi.fn(async () => ({ name: "file", contentType: "text/plain", size: 2, read, close: vi.fn() }));
    const connect = vi.spyOn(AutonomiClient, "connect").mockImplementation(async () => Object.assign(client(), { openFile }));
    const host = new AntHost();
    const { networkId } = await host.open(source(0), { detectType: false });
    const siteNetwork = await siteNetworkToken(networkId, source(0).link);
    const options = { background: false, siteNetwork };
    await expect(host.read(source(0), 0, 1, options)).resolves.toEqual(Uint8Array.of(7));
    await expect(host.read(source(1), 0, 1, options)).rejects.toThrow("Network settings changed");
    host.configure({ bootstrapMultiaddr: "custom", stayConnected: false });
    await expect(host.read(source(0), 1, 1, options)).rejects.toThrow("Network settings changed");
    expect(read).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledOnce();
  });

  it("releases a cancelled media pull before a shared reader finishes opening", async () => {
    const read = vi.fn(async () => Uint8Array.of(7));
    const file = { name: "video.mp4", contentType: "video/mp4", size: 42, readMediaBlock: read, close: vi.fn() };
    let finish!: (value: typeof file) => void;
    const openFile = vi.fn(() => new Promise<typeof file>(resolve => { finish = resolve; }));
    vi.spyOn(AutonomiClient, "connect").mockResolvedValue(Object.assign(client(), { openFile }));
    const host = new AntHost();
    const controller = new AbortController();
    const pull = host.read(source(0), 0, 1, { background: false, media: true, signal: controller.signal });
    const other = host.read(source(0), 1, 1, { background: false, media: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(openFile).toHaveBeenCalledOnce();
    controller.abort("seek");
    await expect(pull).rejects.toBe("seek");
    await vi.advanceTimersByTimeAsync(READER_LINGER_MS);
    expect(read).not.toHaveBeenCalled();
    finish(file);
    await expect(other).resolves.toEqual(Uint8Array.of(7));
    expect(read).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledWith(1, 1, { signal: expect.any(AbortSignal) });
    expect(file.close).not.toHaveBeenCalled();
  });

  it("cancels a stalled open after its last player leaves", async () => {
    let opening!: AbortSignal;
    const openFile = vi.fn((_target, { signal }) => {
      opening = signal;
      return new Promise(() => {});
    });
    vi.spyOn(AutonomiClient, "connect").mockResolvedValue(Object.assign(client(), { openFile }));
    const host = new AntHost();
    const controller = new AbortController();
    const pull = host.read(source(0), 0, 1, { background: false, media: true, signal: controller.signal });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await expect(pull).rejects.toMatchObject({ name: "AbortError" });
    await vi.advanceTimersByTimeAsync(READER_LINGER_MS);
    expect(opening.aborted).toBe(true);
    expect(host.status().openFiles).toBe(0);
    expect(vi.getTimerCount()).toBe(1); // The host's periodic sweep.
  });

  it("bounds shared opens and closes late readers without disturbing a retry", async () => {
    const stale = { name: "stale.mp4", contentType: "video/mp4", size: 42, close: vi.fn() };
    const current = { ...stale, close: vi.fn(), read: vi.fn(async () => Uint8Array.of(7)) };
    let finish!: (value: typeof stale) => void;
    let opening!: AbortSignal;
    const openFile = vi.fn().mockImplementationOnce((_target, { signal }) => {
      opening = signal;
      return new Promise(resolve => { finish = resolve; });
    }).mockResolvedValue(current);
    vi.spyOn(AutonomiClient, "connect").mockResolvedValue(Object.assign(client(), { openFile }));
    const host = new AntHost();
    const failed = expect(host.open(source(0), { detectType: true })).rejects.toThrow("Timed out");
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await failed;
    expect(opening.aborted).toBe(true);
    expect(host.status().openFiles).toBe(0);
    await host.open(source(0), { detectType: true, playback: false });
    expect(current.read).not.toHaveBeenCalled();
    finish(stale);
    await vi.advanceTimersByTimeAsync(0);
    expect(stale.close).toHaveBeenCalledOnce();
    expect(current.close).not.toHaveBeenCalled();
    await expect(host.read(source(0), 0, 1, { background: false })).resolves.toEqual(Uint8Array.of(7));
    expect(openFile).toHaveBeenCalledTimes(2);
  });

  it("withdraws a cancelled media pull while the SDK is still priming", async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ok: true, value: [] });
    vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path, sendMessage } });
    const close = vi.fn();
    const read = vi.fn((_start, _limit, { signal }) => new Promise<Uint8Array>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
    const openFile = vi.fn(async () => ({
      name: "video.mp4", contentType: "video/mp4", size: 500, readMediaBlock: read, close,
      primePlayback: () => new Promise<void>(() => {}),
    }));
    vi.spyOn(AutonomiClient, "connect").mockResolvedValue(Object.assign(client(), { openFile }));
    const host = new AntHost();
    await host.open(source(0), { detectType: true, page: "player" });
    const controller = new AbortController();
    const pull = host.read(source(0), 0, 500, {
      media: true, background: false, signal: controller.signal, page: "player",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledOnce();
    const result = expect(pull).rejects.toThrow("left");
    controller.abort(new Error("left"));
    expect(read.mock.calls[0]![2].signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(READER_SWEEP_INTERVAL_MS + READER_LINGER_MS);
    expect(host.status().openFiles).toBe(0);
    expect(close).toHaveBeenCalledOnce();
    await result;
  });

  it("withdraws a stalled prime after its last page leaves, even for an adopted preview", async () => {
    const sendMessage = vi.fn().mockResolvedValue({ ok: true, value: [] });
    vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path, sendMessage } });
    const close = vi.fn();
    const primePlayback = vi.fn(({ signal }: { signal: AbortSignal }) => new Promise<void>((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
    const openFile = vi.fn(async () => ({
      name: "video.mp4", contentType: "video/mp4", size: 42, primePlayback, close,
    }));
    vi.spyOn(AutonomiClient, "connect").mockResolvedValue(Object.assign(client(), { openFile }));
    const host = new AntHost();
    await host.open(source(0), { detectType: true });
    await host.open(source(0), { detectType: true, page: "player" });
    await vi.advanceTimersByTimeAsync(READER_SWEEP_INTERVAL_MS + READER_LINGER_MS - 1);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(primePlayback).toHaveBeenCalledOnce();
    expect(primePlayback.mock.calls[0]![0].signal.aborted).toBe(true);
    expect(close).toHaveBeenCalledOnce();
    expect(host.status().openFiles).toBe(0);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("holds the replacement reader through a pause and releases it after the player closes", async () => {
    const sendMessage = vi.fn().mockResolvedValueOnce({ ok: true, value: ["playing"] })
      .mockResolvedValue({ ok: true, value: [] });
    vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path, sendMessage } });
    const first = {
      name: "video.mp4", contentType: "video/mp4", size: 42, primePlayback: vi.fn(), close: vi.fn(),
      readMediaBlock: vi.fn().mockRejectedValue(failure("CLIENT_CLOSED")),
    };
    const replacement = { ...first, close: vi.fn(), readMediaBlock: vi.fn().mockResolvedValue(Uint8Array.of(1)) };
    const openFile = vi.fn().mockResolvedValueOnce(first).mockResolvedValue(replacement);
    vi.spyOn(AutonomiClient, "connect").mockImplementation(async () => Object.assign(client(), { openFile }));
    const host = new AntHost();
    const dispatch = createHostHandler(host);
    const { networkId } = await dispatch({ type: "open", source: source(0), page: "playing" });
    const pull = () => dispatch({
      type: "read", source: source(0), start: 0, length: 1,
      background: false, media: true, networkId, page: "playing", readId: "pull",
    });
    await expect(pull()).resolves.toEqual(Uint8Array.of(1));
    expect(first.close).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(READER_SWEEP_INTERVAL_MS);
    expect(sendMessage).toHaveBeenCalledWith({ target: "background", request: { type: "open-pages", clients: ["playing"] } });
    expect(replacement.close).not.toHaveBeenCalled();
    await pull();
    expect(openFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(READER_SWEEP_INTERVAL_MS + READER_LINGER_MS);
    expect(replacement.close).toHaveBeenCalledOnce();
    expect(host.status().openFiles).toBe(0);
  });

  it("keeps a second player that opened during the previous page check", async () => {
    let finish!: (value: { ok: true; value: string[] }) => void;
    const sendMessage = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    vi.stubGlobal("chrome", { runtime: { getURL: (path: string) => path, sendMessage } });
    const close = vi.fn();
    const openFile = vi.fn(async () => ({
      name: "video.mp4", contentType: "video/mp4", size: 42, primePlayback: vi.fn(), close,
    }));
    vi.spyOn(AutonomiClient, "connect").mockResolvedValue(Object.assign(client(), { openFile }));
    const host = new AntHost();
    await host.open(source(0), { detectType: true, page: "previous" });
    await vi.advanceTimersByTimeAsync(READER_SWEEP_INTERVAL_MS);
    expect(sendMessage).toHaveBeenCalledOnce();
    await host.open(source(0), { detectType: true, page: "new-player" });
    finish({ ok: true, value: [] });
    await vi.advanceTimersByTimeAsync(READER_LINGER_MS);
    expect(close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(READER_SWEEP_INTERVAL_MS - READER_LINGER_MS);
    expect(sendMessage).toHaveBeenCalledTimes(2);
    finish({ ok: true, value: [] });
    await vi.advanceTimersByTimeAsync(READER_LINGER_MS);
    expect(close).toHaveBeenCalledOnce();
  });

  it("evicts speculative previews before the next requested file or a playing page", async () => {
    const readers = Array.from({ length: MAX_OPEN_READERS }, () => ({
      name: "video.mp4", contentType: "video/mp4", size: 2_000_000,
      primePlayback: vi.fn(() => new Promise<void>(() => {})), close: vi.fn(),
    }));
    const next = { ...readers[0], read: vi.fn().mockResolvedValue(new Uint8Array([42])), close: vi.fn() };
    const openFile = vi.fn();
    readers.forEach((reader) => openFile.mockResolvedValueOnce(reader));
    openFile.mockResolvedValueOnce(next);
    vi.spyOn(AutonomiClient, "connect").mockResolvedValue(Object.assign(client(), { openFile }));
    const host = new AntHost();
    await host.open(source(0), { detectType: true, page: "playing" });
    for (let i = 1; i < MAX_OPEN_READERS; i++) await host.open(source(i), { detectType: true });
    await vi.advanceTimersByTimeAsync(READER_LINGER_MS);
    expect(host.status().openFiles).toBe(MAX_OPEN_READERS);
    expect(await host.read(source(MAX_OPEN_READERS), 0, 1, { background: false })).toEqual(new Uint8Array([42]));
    expect(readers[0]!.close).not.toHaveBeenCalled();
    expect(readers[1]!.close).toHaveBeenCalledOnce();
    expect(next.close).not.toHaveBeenCalled();
    expect(host.status().openFiles).toBe(MAX_OPEN_READERS);
  });

  it("protects overlapping opens and trims overflow once a read finishes", async () => {
    let finish!: () => void;
    const delayed = new Promise<Uint8Array>((resolve) => { finish = () => resolve(new Uint8Array([1])); });
    const close = vi.fn();
    const openFile = vi.fn(async () => ({
      size: 100, contentType: "image/png", name: "image.png", read: () => delayed, close,
    }));
    vi.spyOn(AutonomiClient, "connect").mockResolvedValue(Object.assign(client(), { openFile }));
    const host = new AntHost();
    const reads = Array.from({ length: MAX_OPEN_READERS + 1 }, (_, i) => host.read(source(i), 0, 1, { background: false }));
    await vi.advanceTimersByTimeAsync(0);
    expect(close).not.toHaveBeenCalled();
    finish();
    expect(await Promise.all(reads)).toHaveLength(MAX_OPEN_READERS + 1);
    expect(close).toHaveBeenCalledOnce();
    expect(host.status().openFiles).toBe(MAX_OPEN_READERS);
  });
});

describe("playback SDK lifecycle", () => {
  it("lets a download join a foreground exact read while every bulk slot is busy", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let release!: () => void;
    const busy = scheduler.run(1, () => new Promise<void>((done) => { release = done; }));
    await Promise.resolve();
    const read = vi.fn(async () => Uint8Array.of(7));
    const ranges = new FileReads({ size: 20, primePlayback: vi.fn(), read } as unknown as PublicFileReader);
    const foreground = ranges.read(0, 1);
    const download = ranges.read(0, 1, scheduler);
    expect(scheduler.waiting).toBe(0);
    expect(await Promise.all([foreground, download])).toEqual([Uint8Array.of(7), Uint8Array.of(7)]);
    expect(read).toHaveBeenCalledOnce();
    const fresh = ranges.read(0, 1, scheduler);
    expect(scheduler.waiting).toBe(1);
    release();
    await Promise.all([busy, fresh]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives a download joining an active range its full deadline", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let finish!: () => void;
    const read = vi.fn((_start, _length, { signal }: { signal?: AbortSignal } = {}) =>
      new Promise<Uint8Array>((resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason));
        finish = () => resolve(Uint8Array.of(7));
      }));
    const ranges = new FileReads({ size: 20, read } as unknown as PublicFileReader);
    const old = expect(ranges.read(0, 1, scheduler)).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    const fresh = expect(ranges.read(0, 1, scheduler)).resolves.toEqual(Uint8Array.of(7));
    await vi.advanceTimersByTimeAsync(2);
    await old;
    expect(scheduler.active).toBe(1);
    finish();
    await fresh;
    expect(read).toHaveBeenCalledOnce();
    expect(scheduler.active).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a promoted range alive after its original queue deadline", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let release!: () => void;
    const busy = scheduler.run(1, () => new Promise<void>(resolve => { release = resolve; }));
    const read = vi.fn((_start, _length, { signal }) => new Promise<Uint8Array>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      setTimeout(() => resolve(Uint8Array.of(5)), 10);
    }));
    const ranges = new FileReads({ size: 20, primePlayback: vi.fn(), read } as unknown as PublicFileReader);
    const old = expect(ranges.read(0, 1, scheduler)).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect(scheduler.waiting).toBe(1);
    const fresh = expect(ranges.read(0, 1)).resolves.toEqual(Uint8Array.of(5));
    await vi.advanceTimersByTimeAsync(10);
    await Promise.all([old, fresh]);
    expect(read).toHaveBeenCalledOnce();
    release();
    await busy;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a newer foreground read joinable when the first waiter times out", async () => {
    let finish!: (bytes: Uint8Array) => void;
    const read = vi.fn((_start, _length, { signal }) => new Promise<Uint8Array>((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      finish = resolve;
    }));
    const ranges = new FileReads({ size: 20, primePlayback: vi.fn(), read } as unknown as PublicFileReader);
    const first = expect(ranges.read(0, 1)).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    const second = ranges.read(0, 1);
    await vi.advanceTimersByTimeAsync(1);
    await first;
    const scheduler = new ReadScheduler(1, 100);
    const download = ranges.read(0, 1, scheduler);
    expect(scheduler.active).toBe(0);
    finish(Uint8Array.of(7));
    expect(await Promise.all([second, download])).toEqual([Uint8Array.of(7), Uint8Array.of(7)]);
    expect(read).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("joins an active download before re-entering a saturated scheduler", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let finish!: (bytes: Uint8Array) => void;
    const read = vi.fn(() => new Promise<Uint8Array>(resolve => { finish = resolve; }));
    const ranges = new FileReads({ size: 20, primePlayback: vi.fn(), read } as unknown as PublicFileReader);
    const first = ranges.read(0, 1, scheduler);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledOnce();
    const retry = ranges.read(0, 1, scheduler);
    expect(scheduler.waiting).toBe(0);
    expect(scheduler.active).toBe(1);
    finish(Uint8Array.of(5));
    expect(await Promise.all([first, retry])).toEqual([Uint8Array.of(5), Uint8Array.of(5)]);
    expect(read).toHaveBeenCalledOnce();
    expect(scheduler.active).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    const fresh = ranges.read(0, 1, scheduler);
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
    finish(Uint8Array.of(5));
    await fresh;
  });

  it("uses the SDK metadata helper and withdraws active reads on timeout", async () => {
    const signals: AbortSignal[] = [];
    const reader = {
      size: 20,
      primePlayback: vi.fn(async () => {}),
      readMediaBlock: vi.fn((_start, _length, { signal }) => {
        signals.push(signal);
        return new Promise<Uint8Array>((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason));
        });
      }),
      close: vi.fn(),
    };
    const ranges = new FileReads(reader as unknown as PublicFileReader);
    await ranges.primePlayback();
    expect(reader.primePlayback).toHaveBeenCalledOnce();
    expect(reader.readMediaBlock).not.toHaveBeenCalled();
    const first = expect(ranges.readMediaBlock(0, 1)).rejects.toThrow(/timed out/i);
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await first;
    expect(signals[0]?.aborted).toBe(true);
    const retry = expect(ranges.readMediaBlock(0, 1)).rejects.toMatchObject({ name: "AbortError" });
    ranges.close();
    await retry;
    expect(signals[1]?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("promotes a queued pull once and shares it with subsequent exact reads", async () => {
    const scheduler = new ReadScheduler(1, 100);
    let release!: () => void;
    const busy = scheduler.run(1, () => new Promise<void>((done) => { release = done; }));
    await Promise.resolve();
    let finish!: (bytes: Uint8Array) => void;
    const shared = new Promise<Uint8Array>((done) => { finish = done; });
    const read = vi.fn(() => shared);
    const ranges = new FileReads({ size: 20, primePlayback: vi.fn(), read } as unknown as PublicFileReader);
    const queued = ranges.read(0, 1, scheduler);
    expect(scheduler.waiting).toBe(1);
    const promoted = ranges.read(0, 1);
    await Promise.resolve();
    expect(scheduler.waiting).toBe(0);
    expect(read).toHaveBeenCalledOnce();
    const active = ranges.read(0, 1);
    expect(read).toHaveBeenCalledOnce();
    finish(Uint8Array.of(7));
    await Promise.all([queued, promoted, active]);
    release();
    await busy;
    expect(vi.getTimerCount()).toBe(0);
  });
});
