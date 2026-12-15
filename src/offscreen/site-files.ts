// A static site opens again on its sandbox origin. Keep a small window of
// verified, unmodified files across that navigation and reader eviction.
export const SITE_FILE_LIFETIME_MS = 120_000;
const MAX_SITE_FILES = 16;
const MAX_FILE_BYTES = 256 * 1024;

export class SiteFiles {
  readonly #files = new Map<string, { bytes: Uint8Array; expires: number }>();

  async read(key: string, size: number, start: number, length: number, load: () => Promise<Uint8Array>): Promise<Uint8Array> {
    if (size > MAX_FILE_BYTES || start !== 0 || length !== size) return load();
    const existing = this.#files.get(key);
    if (existing && existing.expires > Date.now() && existing.bytes.length === size) return existing.bytes;
    const bytes = await load();
    if (bytes.length === size) {
      this.#files.delete(key);
      this.#files.set(key, { bytes, expires: Date.now() + SITE_FILE_LIFETIME_MS });
      if (this.#files.size > MAX_SITE_FILES) this.#files.delete(this.#files.keys().next().value!);
    }
    return bytes;
  }

  sweep(): void {
    const now = Date.now();
    for (const [key, file] of this.#files) if (file.expires <= now) this.#files.delete(key);
  }
}
