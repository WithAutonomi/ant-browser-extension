interface Waiter {
  readonly fileSize: number;
  readonly large: boolean;
  readonly order: number;
  readonly task: () => Promise<unknown>;
  readonly start: (background: boolean) => void;
}

/**
 * Orders background reads so small files finish first. Reads of smaller files
 * start before reads of larger ones, at most `maxActive` run at once, and
 * while any smaller-file read is running or waiting, large files are limited
 * to one read between them. A large file alone gets every slot.
 */
export class ReadScheduler {
  readonly #maxActive: number;
  readonly #largeFileBytes: number;
  readonly #waiting: Waiter[] = [];
  #order = 0;
  #activeSmall = 0;
  #activeLarge = 0;

  constructor(maxActive: number, largeFileBytes: number) {
    this.#maxActive = maxActive;
    this.#largeFileBytes = largeFileBytes;
  }

  get active(): number {
    return this.#activeSmall + this.#activeLarge;
  }

  get waiting(): number {
    return this.#waiting.length;
  }

  /** A foreground consumer joined this download. Start it outside the bulk
   * limit if it is still queued. An active task already has a slot. */
  promote(task: () => Promise<unknown>): void {
    const index = this.#waiting.findIndex((waiter) => waiter.task === task);
    if (index < 0) return;
    this.#waiting.splice(index, 1)[0]!.start(false);
    this.#pump();
  }

  async run<Value>(fileSize: number, task: () => Promise<Value>, signal?: AbortSignal): Promise<Value> {
    const large = fileSize > this.#largeFileBytes;
    signal?.throwIfAborted();
    const background = await new Promise<boolean>((resolve, reject) => {
      const start = (background: boolean) => {
        signal?.removeEventListener("abort", cancel);
        resolve(background);
      };
      const waiter = { fileSize, large, order: this.#order++, task, start };
      const cancel = () => {
        this.#waiting.splice(this.#waiting.indexOf(waiter), 1);
        reject(signal?.reason);
        this.#pump();
      };
      signal?.addEventListener("abort", cancel, { once: true });
      this.#waiting.push(waiter);
      this.#pump();
    });
    try {
      signal?.throwIfAborted();
      return await task();
    } finally {
      if (background) {
        if (large) this.#activeLarge -= 1;
        else this.#activeSmall -= 1;
        this.#pump();
      }
    }
  }

  #pump(): void {
    this.#waiting.sort((a, b) => a.fileSize - b.fileSize || a.order - b.order);
    let index = 0;
    while (index < this.#waiting.length && this.active < this.#maxActive) {
      const waiter = this.#waiting[index]!;
      const smallerWork = this.#activeSmall > 0 || this.#waiting.some((other) => !other.large);
      if (waiter.large && this.#activeLarge > 0 && smallerWork) {
        index += 1;
        continue;
      }
      this.#waiting.splice(index, 1);
      if (waiter.large) this.#activeLarge += 1;
      else this.#activeSmall += 1;
      waiter.start(true);
    }
  }
}
