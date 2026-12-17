import type { PublicFileReader } from "@withautonomi/ant-browser-sdk";
import { MEDIA_PRIME_HEAD_BYTES, MEDIA_PRIME_TAIL_BYTES } from "../shared/constants.js";
import { waitForRead } from "../shared/read-timeout.js";
import type { ReadScheduler } from "./scheduler.js";

// The core can spend up to 400 s waiting for admission. Bound each shared
// wait, including queue time, independently of individual browser requests.
export const READ_LIMIT_MS = 420_000;

// SDK 0.1.5 supports exact reads only. A playback build also exposes the
// bounded read that can stop before the next record.
type PlaybackReader = Omit<PublicFileReader, "primePlayback" | "readMediaBlock"> & {
  readMediaBlock?(start: number, limit: number, options?: { signal: AbortSignal }): Promise<Uint8Array>;
  primePlayback?(options?: { signal: AbortSignal }): Promise<void>;
};

/** Own queue promotion and browser deadlines. Readers supporting primePlayback
 * also join and cancel active requests inside the SDK. */
export class FileReads {
  readonly #pending = new Map<string, { wait: () => Promise<Uint8Array>; promote: () => void; queued: boolean }>();
  readonly #lifetime = new AbortController();
  readonly #reader: PlaybackReader;

  constructor(reader: PublicFileReader) {
    this.#reader = reader;
  }

  read(start: number, length: number, scheduler?: ReadScheduler): Promise<Uint8Array> {
    return this.#request(start, length, false, scheduler);
  }

  readMediaBlock(start: number, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
    if (signal && this.#reader.primePlayback && this.#reader.readMediaBlock) {
      // Only a capable SDK can withdraw one waiter from a shared read.
      return this.#withDeadline((active) => this.#reader.readMediaBlock!(start, limit, { signal: active }), signal);
    }
    return this.#request(start, limit, !!this.#reader.readMediaBlock);
  }

  async primePlayback(): Promise<void> {
    if (this.#reader.primePlayback) {
      // Priming is optional. Playback reports any actual read failure.
      try {
        await this.#withDeadline((signal) => this.#reader.primePlayback!({ signal }));
      } catch {
        // Closing a tab can interrupt the probes.
      }
      return;
    }
    // Compatibility for SDK 0.1.5, which exposes only exact reads.
    const { size } = this.#reader;
    if (!size) return;
    const head = Math.min(MEDIA_PRIME_HEAD_BYTES, size);
    const start = Math.max(head, size - MEDIA_PRIME_TAIL_BYTES);
    const reads = [this.read(0, head)];
    if (start < size) reads.push(this.read(start, size - start));
    await Promise.allSettled(reads);
  }

  async #withDeadline<T>(run: (signal: AbortSignal) => Promise<T>, caller?: AbortSignal): Promise<T> {
    const timeout = new AbortController();
    const signal = AbortSignal.any([this.#lifetime.signal, timeout.signal, ...(caller ? [caller] : [])]);
    signal.throwIfAborted();
    try {
      return await waitForRead(run(signal), READ_LIMIT_MS, signal);
    } catch (error) {
      timeout.abort(error);
      throw error;
    }
  }

  #request(start: number, length: number, media: boolean, scheduler?: ReadScheduler): Promise<Uint8Array> {
    // An exact download cannot join a pull that might return fewer bytes.
    const key = `${media ? "media:" : ""}${start}+${length}`;
    const managed = !!this.#reader.primePlayback;
    const existing = this.#pending.get(key);
    // Downloads join before scheduler admission. A foreground caller can
    // join an active SDK read directly with its own deadline.
    if (existing && (scheduler || !managed || existing.queued)) {
      // A player joining a queued download should not wait for a bulk slot.
      if (!scheduler) existing.promote();
      return existing.wait();
    }

    const queued = new AbortController();
    const signal = AbortSignal.any([this.#lifetime.signal, queued.signal]);
    const forget = () => {
      if (this.#pending.get(key) === entry) this.#pending.delete(key);
    };
    const run = async () => {
      signal.throwIfAborted();
      if (scheduler) entry.queued = false;
      if (media && this.#reader.readMediaBlock) {
        return managed
          ? this.#reader.readMediaBlock(start, length, { signal })
          : this.#reader.readMediaBlock(start, length);
      }
      return managed ? this.#reader.read(start, length, { signal }) : this.#reader.read(start, length);
    };
    const reading = scheduler ? scheduler.run(this.#reader.size, run, signal) : run();
    const operation = reading.finally(forget);

    let waiting: Promise<Uint8Array> | undefined;
    const wait = () => waiting ??= waitForRead(operation, READ_LIMIT_MS, this.#lifetime.signal)
      .catch((error: unknown) => {
        // Withdraw queued work and cancel our SDK waiter. For older SDKs
        // the signal only controls the queue. An active call still holds
        // its scheduler slot and remains joinable until WASM settles.
        queued.abort(error);
        throw error;
      })
      .finally(() => { waiting = undefined; });
    const entry = { wait, promote: () => scheduler?.promote(run), queued: !!scheduler };
    // A download can arrive after a foreground read. Keep the newest
    // exact waiter available even if an earlier SDK waiter times out.
    if (!media || !managed) this.#pending.set(key, entry);
    return wait();
  }

  close(reason?: unknown): void {
    this.#lifetime.abort(reason);
    this.#reader.close();
  }
}
