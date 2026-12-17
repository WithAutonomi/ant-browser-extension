import type { PublicFileReader } from "@withautonomi/ant-browser-sdk";
import { waitForRead } from "../shared/read-timeout.js";
import type { ReadScheduler } from "./scheduler.js";

// The core can spend up to 400 s waiting for admission. Give each consumer
// its own deadline, including time spent waiting for a scheduler slot.
export const READ_LIMIT_MS = 420_000;

interface PendingRead {
  readonly operation: Promise<Uint8Array>;
  readonly controller: AbortController;
  readonly promote: () => void;
  waiters: number;
}

/** Share scheduler admission for exact reads. The SDK manages playback pulls. */
export class FileReads {
  readonly #pending = new Map<string, PendingRead>();
  readonly #lifetime = new AbortController();
  readonly #reader: PublicFileReader;

  constructor(reader: PublicFileReader) {
    this.#reader = reader;
  }

  async read(start: number, length: number, scheduler?: ReadScheduler): Promise<Uint8Array> {
    const key = `${start}+${length}`;
    let pending = this.#pending.get(key);
    if (!pending) {
      const controller = new AbortController();
      const signal = AbortSignal.any([this.#lifetime.signal, controller.signal]);
      signal.throwIfAborted();
      const run = () => this.#reader.read(start, length, { signal });
      const reading = scheduler ? scheduler.run(this.#reader.size, run, signal) : run();
      const operation = reading.finally(() => {
        if (this.#pending.get(key) === pending) this.#pending.delete(key);
      });
      pending = { operation, controller, promote: () => scheduler?.promote(run), waiters: 0 };
      this.#pending.set(key, pending);
    } else if (!scheduler) {
      pending.promote();
    }

    // Each consumer gets a full deadline, including time spent in the queue.
    pending.waiters++;
    try {
      return await waitForRead(pending.operation, READ_LIMIT_MS, this.#lifetime.signal);
    } finally {
      if (--pending.waiters === 0 && this.#pending.get(key) === pending) {
        this.#pending.delete(key);
        pending.controller.abort();
      }
    }
  }

  readMediaBlock(start: number, limit: number, signal?: AbortSignal): Promise<Uint8Array> {
    return this.#withDeadline((active) => this.#reader.readMediaBlock(start, limit, { signal: active }), signal);
  }

  async primePlayback(): Promise<void> {
    try {
      await this.#withDeadline((signal) => this.#reader.primePlayback({ signal }));
    } catch {
      // Probing is optional. Playback reports any actual read failure.
    }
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

  close(reason?: unknown): void {
    this.#lifetime.abort(reason);
    this.#reader.close();
  }
}
