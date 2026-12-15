import type { PublicFileReader } from "@withautonomi/ant-browser-sdk";
import { waitForRead } from "../shared/read-timeout.js";
import type { ReadScheduler } from "./scheduler.js";

// The core can spend up to 400 s waiting for admission. Bound each shared
// wait, including queue time, independently of individual browser requests.
export const READ_LIMIT_MS = 420_000;

// SDK 0.1.5 supports exact reads only. A playback build also exposes the
// bounded read that can stop before the next record.
type PlaybackReader = PublicFileReader & {
  readMediaBlock?(start: number, limit: number): Promise<Uint8Array>;
};

/** One outstanding operation per range and response contract. */
export class FileReads {
  readonly #pending = new Map<string, { wait: () => Promise<Uint8Array>; promote: () => void }>();
  readonly #lifetime = new AbortController();
  readonly #reader: PlaybackReader;

  constructor(reader: PublicFileReader) {
    this.#reader = reader;
  }

  read(start: number, length: number, scheduler?: ReadScheduler): Promise<Uint8Array> {
    return this.#request(start, length, false, scheduler);
  }

  readMediaBlock(start: number, limit: number): Promise<Uint8Array> {
    return this.#request(start, limit, !!this.#reader.readMediaBlock);
  }

  #request(start: number, length: number, media: boolean, scheduler?: ReadScheduler): Promise<Uint8Array> {
    // An exact download cannot join a pull that might return fewer bytes.
    const key = `${media ? "media:" : ""}${start}+${length}`;
    const existing = this.#pending.get(key);
    if (existing) {
      // A player joining a queued download should not wait for a bulk slot.
      if (!scheduler) existing.promote();
      return existing.wait();
    }

    const queued = new AbortController();
    const signal = AbortSignal.any([this.#lifetime.signal, queued.signal]);
    const run = async () => {
      signal.throwIfAborted();
      // The SDK signal only interrupts its JS wrapper. Keep the range and
      // any scheduler slot until the underlying WASM call actually settles.
      return media && this.#reader.readMediaBlock
        ? this.#reader.readMediaBlock(start, length)
        : this.#reader.read(start, length);
    };
    const reading = scheduler ? scheduler.run(this.#reader.size, run, signal) : run();
    const operation = reading.finally(() => this.#pending.delete(key));

    let waiting: Promise<Uint8Array> | undefined;
    const wait = () => waiting ??= waitForRead(operation, READ_LIMIT_MS, this.#lifetime.signal)
      .catch((error: unknown) => {
        // A task still in the queue can be withdrawn. A retry of an active
        // read gets a new wait on the same operation.
        queued.abort(error);
        throw error;
      })
      .finally(() => { waiting = undefined; });
    this.#pending.set(key, { wait, promote: () => scheduler?.promote(run) });
    return wait();
  }

  close(reason?: unknown): void {
    this.#lifetime.abort(reason);
    this.#reader.close();
  }
}
