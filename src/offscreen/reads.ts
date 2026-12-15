import type { PublicFileReader } from "@withautonomi/ant-browser-sdk";
import type { ReadScheduler } from "./scheduler.js";

// The core can spend up to 400 s waiting for admission. Cap the SDK
// operation separately from any individual browser request for its bytes.
export const READ_LIMIT_MS = 420_000;

/** One outstanding operation per exact range, including queued and speculative reads. */
export class FileReads {
  readonly #pending = new Map<string, { promise: Promise<Uint8Array>; promote: () => void }>();
  readonly #lifetime = new AbortController();
  readonly #reader: PublicFileReader;

  constructor(reader: PublicFileReader) {
    this.#reader = reader;
  }

  read(start: number, length: number, scheduler?: ReadScheduler): Promise<Uint8Array> {
    const key = `${start}+${length}`;
    const existing = this.#pending.get(key);
    if (existing) {
      // A player joining a queued download should not wait for a bulk slot.
      if (!scheduler) existing.promote();
      return existing.promise;
    }

    const timeout = new AbortController();
    const signal = AbortSignal.any([this.#lifetime.signal, timeout.signal]);
    const timer = setTimeout(() => timeout.abort(new Error("Autonomi range read timed out")), READ_LIMIT_MS);
    const run = async () => {
      signal.throwIfAborted();
      return this.#reader.read(start, length, { signal });
    };
    const reading = scheduler ? scheduler.run(this.#reader.size, run, signal) : run();
    const pending = reading.finally(() => {
      clearTimeout(timer);
      this.#pending.delete(key);
    });
    this.#pending.set(key, { promise: pending, promote: () => scheduler?.promote(run) });
    return pending;
  }

  close(reason?: unknown): void {
    this.#lifetime.abort(reason);
    this.#reader.close();
  }
}
