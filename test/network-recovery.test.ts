import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AutonomiClient, type PublicFileReader } from "@withautonomi/ant-browser-sdk";
import { siteReadTimeoutMs } from "../src/shared/site-domain.js";
import { waitForRead } from "../src/background/read-timeout.js";
import { AntHost } from "../src/offscreen/host.js";
import { FileReads, READ_LIMIT_MS } from "../src/offscreen/reads.js";
import { ReadScheduler } from "../src/offscreen/scheduler.js";
import { BLOCK_TIMEOUT_MS, SITE_QUESTION_TIMEOUT_MS } from "../src/shared/constants.js";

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
    expect(ranges.read(5, 5)).toBe(first);
    const timedOut = expect(waitForRead(first, BLOCK_TIMEOUT_MS)).rejects.toThrow("Timed out");
    await vi.advanceTimersByTimeAsync(BLOCK_TIMEOUT_MS);
    await timedOut;
    const second = ranges.read(5, 5);
    expect(read).toHaveBeenCalledOnce();
    finish(new Uint8Array(5));
    expect(await second).toHaveLength(5);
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
    expect(player).toBe(download);
    expect(scheduler.waiting).toBe(0);
    expect(await player).toEqual(new Uint8Array([42]));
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

  it("bounds stuck SDK reads and aborts remaining work on close", async () => {
    expect(BLOCK_TIMEOUT_MS).toBeLessThan(READ_LIMIT_MS);
    const read = vi.fn((_start, _length, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    }));
    const reader = { read, close: vi.fn() };
    const ranges = new FileReads(reader as unknown as PublicFileReader);
    const timeout = expect(ranges.read(1, 2)).rejects.toThrow("timed out");
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS);
    await timeout;
    const retry = ranges.read(1, 2);
    ranges.close();
    await expect(retry).rejects.toMatchObject({ name: "AbortError" });
    expect(reader.close).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });
});
