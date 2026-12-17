import {
  AutonomiClient,
  decodeManifest,
  manifestFileName,
  parseManifestLink,
  type Manifest,
  type ManifestEntry,
  type PrivateFileReference,
} from "@withautonomi/ant-browser-sdk";
import {
  ANT_LINK_PREFIX,
  CLIENT_IDLE_MS,
  LARGE_FILE_BYTES,
  MANIFEST_MAGIC,
  MAX_BACKGROUND_READS,
  MAX_CACHED_SITES,
  MAX_SITE_MANIFEST_BYTES,
  MAX_OPEN_READERS,
  MAX_READ_BYTES,
  RECONNECT_INTERVAL_MS,
  READER_SWEEP_INTERVAL_MS,
  SNIFF_BYTES,
  READER_LINGER_MS,
  WASM_PATH,
} from "../shared/constants.js";
import { previewKind, resolveContentType, sniffContentType } from "../shared/content-type.js";
import { inlineManifestBytes, parseSiteBody, rawDataMapBytes, sourceKey, type AntSource } from "../shared/link.js";
import { checkBootstrap, isTransientConnectionError, siteNetworkToken } from "../shared/connection.js";
import { askBackground } from "../shared/messaging.js";
import { waitForRead } from "../shared/read-timeout.js";
import type { ConnectionState, FileInfo, HostConfig, HostStatus, LinkDescription } from "../shared/protocol.js";
import { fileNameOf, resolveFilesPath, resolvePagePath, resolveSitePath, siteIndexOf, type SiteResolution } from "../shared/site.js";
import { FileReads, READ_LIMIT_MS } from "./reads.js";
import { SiteFiles } from "./site-files.js";
import { ReadScheduler } from "./scheduler.js";

/** What the client reads for a source. */
type ReadTarget = string | PrivateFileReference | ManifestEntry;

/** A target, and the name its link gave it when the file itself has none. */
interface NamedTarget {
  readonly target: ReadTarget;
  readonly siteEntry?: boolean;
  readonly name?: string;
}

const UNKNOWN_TYPE = "application/octet-stream";
const HTML_TYPE = "text/html";
const NO_BYTES = new Uint8Array(0);

interface OpenFile {
  readonly reads: FileReads;
  readonly siteFiles?: SiteFiles;
  /** Final once the type is detected; until then the declared or name-based type. */
  info: FileInfo;
  /** Resolves to the detected info; started by the first caller that needs it. */
  typed: Promise<FileInfo> | undefined;
}

interface ReaderSlot {
  readonly opening: Promise<OpenFile>;
  readonly openController: AbortController;
  /** Only a pending preview without a player can delay idle cleanup. */
  prime: "none" | "preview" | "started";
  lastUsed: number;
  activeReads: number;
  /** Pages playing the file; it stays open while any of them is open. */
  readonly pages: Set<string>;
  /** Closes the file once nothing has used it for a moment. */
  closeTimer?: ReturnType<typeof setTimeout> | undefined;
}

const MAX_CACHED_LINKS = 64;

/**
 * What the file stored at an address opens as, when it is more than a file:
 * a manifest, which is a website when it has an index page at its root and a
 * list of files when it has none; or one HTML file, which is a website of
 * that one page.
 */
type Stored =
  | {
      readonly kind: "manifest";
      readonly site: boolean;
      readonly manifest: Manifest;
      readonly entries: ReadonlyMap<string, ManifestEntry>;
      readonly names: ReadonlySet<string>;
    }
  | { readonly kind: "page" };

/**
 * Owns the extension's single Autonomi network client and its open readers.
 *
 * Every tab, page resource, and stream shares this client, so connections and
 * verified records are reused. A file is open only while it is used: it
 * closes moments after its last read, or, for video and audio played in a
 * tab, once that tab no longer shows it. The client connects on first use and
 * closes after a period without work, unless it stays connected.
 */
export class AntHost {
  #clientPromise: Promise<AutonomiClient> | undefined;
  #connected: AutonomiClient | undefined;
  #config: HostConfig = { bootstrapMultiaddr: "", stayConnected: false };
  #lastConnectAttempt = 0;
  #networkId = crypto.randomUUID();
  #lifetime = new AbortController();
  #state: ConnectionState = "idle";
  #network = "mainnet";
  #message?: string;
  #siteFiles = new SiteFiles();
  #readers = new Map<string, ReaderSlot>();
  #links = new Map<string, ReturnType<typeof parseManifestLink>>();
  /** What file links hold, read once; `undefined` for a plain file. Content never changes at an address. */
  #held = new Map<string, Promise<Stored | undefined>>();
  #lastActivity = Date.now();
  readonly #wasmUrl = chrome.runtime.getURL(WASM_PATH);
  readonly #scheduler = new ReadScheduler(MAX_BACKGROUND_READS, LARGE_FILE_BYTES);

  constructor() {
    setInterval(() => this.#sweep(), READER_SWEEP_INTERVAL_MS);
  }

  status(): HostStatus {
    const peerId = this.#connected?.connection.bootstrap.peerId;
    return {
      state: this.#state,
      network: this.#network,
      openFiles: this.#readers.size,
      ...(this.#message ? { message: this.#message } : {}),
      ...(peerId ? { peerId } : {}),
    };
  }

  /** A closed SDK client invalidates all its readers. Replay read-only
   * requests once, sharing the replacement client across concurrent callers. */
  async recover<T>(request: () => Promise<T>): Promise<T> {
    const revision = this.#networkId;
    if (this.#connected?.closed) this.#closeClient("The network client closed");
    for (let attempt = 0; ; attempt++) {
      const lifetime = this.#lifetime;
      try {
        return await request();
      } catch (error) {
        if (revision !== this.#networkId || (error as { code?: string })?.code !== "CLIENT_CLOSED") throw error;
        if (this.#lifetime === lifetime) this.#closeClient("The network client closed");
        if (attempt > 0) throw error;
      }
    }
  }

  async connect(): Promise<HostStatus> {
    await this.#client();
    return this.status();
  }

  /**
   * Apply network settings. A changed network drops the client so the next
   * request reconnects; a client that should stay connected connects now.
   */
  configure(config: HostConfig): HostStatus {
    const changed = config.bootstrapMultiaddr !== this.#config.bootstrapMultiaddr;
    this.#config = config;
    this.#network = config.bootstrapMultiaddr ? "custom" : "mainnet";
    if (changed) {
      this.#networkId = crypto.randomUUID();
      this.#closeClient("Network settings changed; reconnects on next use");
    }
    this.#connectAhead();
    return this.status();
  }

  /** Connect before anything asks, when the client should stay connected. */
  #connectAhead(): void {
    if (!this.#config.stayConnected || this.#clientPromise) return;
    this.#client().catch(() => undefined);
  }

  /**
   * Describe a link without touching the network. With `stored`, a file link
   * whose file is a manifest that is not a website is described as that
   * manifest, which reads the file.
   */
  async describe(
    link: string,
    { stored = false, expectedBootstrap }: { stored?: boolean; expectedBootstrap?: string } = {},
  ): Promise<LinkDescription> {
    checkBootstrap(expectedBootstrap, this.#config.bootstrapMultiaddr);
    const { signal } = this.#lifetime;
    if (rawDataMapBytes(link)) return { kind: "datamap" };
    const parsed = await this.#parseLink(link);
    signal.throwIfAborted();
    if (parsed.kind === "manifest") return describeManifest(parsed.manifest);
    const held = stored ? await this.#stored(link) : undefined;
    signal.throwIfAborted();
    return held?.kind === "manifest" && !held.site ? describeManifest(held.manifest) : { kind: "file" };
  }

  /**
   * Resolve a path at a file link: inside the website there, or among the
   * files of the manifest there, or report that the file is neither.
   */
  async site(link: string, path: string): Promise<SiteResolution> {
    const held = await this.#stored(link);
    if (!held) return { kind: "not-site" };
    if (held.kind === "page") return resolvePagePath(path);
    return held.site ? resolveSitePath(held.names, path) : resolveFilesPath(held.names, path);
  }

  /**
   * Open a file. With `detectType`, wait for its type when the name and
   * metadata do not give it (one record, which the first read needs anyway),
   * and read media ahead for a player.
   */
  async open(
    source: AntSource,
    { detectType, playback = true, page }: { detectType: boolean; playback?: boolean; page?: string },
  ): Promise<FileInfo> {
    return this.#holding(source, async (file, slot) => {
      if (!detectType) return file.info;
      const info = await this.#detectType(file);
      if (playback && isMedia(info.contentType)) {
        if (page) slot.pages.add(page);
        if (slot.prime === "none") {
          slot.prime = page ? "started" : "preview";
          void file.reads.primePlayback().finally(() => {
            if (slot.prime !== "preview") return;
            slot.prime = "started";
            this.#touch(sourceKey(source), slot);
          });
        }
      }
      return info;
    });
  }

  async read(
    source: AntSource,
    start: number,
    length: number,
    { background, media = false, signal, page, networkId, siteNetwork }: {
      background: boolean; media?: boolean; signal?: AbortSignal; page?: string; networkId?: string; siteNetwork?: string;
    },
  ): Promise<Uint8Array> {
    const current = this.#networkId;
    if ((networkId !== undefined && networkId !== current) ||
        (siteNetwork !== undefined && siteNetwork !== await siteNetworkToken(current, source.link)) ||
        current !== this.#networkId) {
      throw new Error("Network settings changed. Reopen this link to resume.");
    }
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(length) || length < 0 || length > MAX_READ_BYTES) {
      throw new RangeError(`Invalid read range ${start}+${length}`);
    }
    signal?.throwIfAborted();
    return this.#holding(source, (file, slot) => {
      // Opening can outlive an HTTP pull. In particular, an older SDK
      // cannot withdraw a new read once it has been dispatched.
      signal?.throwIfAborted();
      if (media && !background) {
        // A reconnect can replace the reader between HTTP headers and a pull.
        if (page) slot.pages.add(page);
        return file.reads.readMediaBlock(start, length, signal);
      }
      const load = () => file.reads.read(start, length, background ? this.#scheduler : undefined);
      return file.siteFiles
        ? file.siteFiles.read(sourceKey(source), file.info.size, start, length, load)
        : load();
    }, signal);
  }

  /** Reserve the slot before eviction and keep it through opening and use. */
  async #holding<T>(
    source: AntSource,
    work: (file: OpenFile, slot: ReaderSlot) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    this.#lastActivity = Date.now();
    const key = sourceKey(source);
    const slot = this.#readers.get(key) ?? this.#newSlot(key, source);
    slot.activeReads += 1;
    clearTimeout(slot.closeTimer);
    this.#evictOverflow();
    try {
      // One cancelled player may leave while another still needs this open.
      const file = await (signal ? waitForRead(slot.opening, READ_LIMIT_MS, signal) : slot.opening);
      return await work(file, slot);
    } finally {
      slot.activeReads -= 1;
      this.#touch(key, slot);
      this.#lastActivity = Date.now();
    }
  }

  /**
   * Note a use of a file, and close it shortly after the last one unless a
   * page is playing it. Loading it again then opens it afresh.
   */
  #touch(key: string, slot: ReaderSlot): void {
    if (this.#readers.get(key) !== slot) return;
    slot.lastUsed = Date.now();
    clearTimeout(slot.closeTimer);
    slot.closeTimer = undefined;
    if (slot.activeReads > 0 || slot.pages.size > 0) return;
    // All slots may have been in use when this read started.
    this.#evictOverflow();
    if (this.#readers.get(key) !== slot || slot.prime === "preview") return;
    slot.closeTimer = setTimeout(() => {
      if (this.#readers.get(key) !== slot || slot.activeReads > 0 || slot.pages.size > 0) return;
      this.#readers.delete(key);
      closeSlot(slot);
    }, READER_LINGER_MS);
  }

  /** Let go of files whose pages have closed or moved on. */
  async #releaseClosedPages(): Promise<void> {
    const pages = new Set<string>();
    const checked = new Map<ReaderSlot, string[]>();
    for (const slot of this.#readers.values()) {
      if (!slot.pages.size) continue;
      checked.set(slot, [...slot.pages]);
      for (const page of slot.pages) pages.add(page);
    }
    if (pages.size === 0) return;
    let open: Set<string>;
    try {
      open = new Set(await askBackground({ type: "open-pages", clients: [...pages] }));
    } catch {
      return; // Ask again at the next sweep.
    }
    for (const [key, slot] of this.#readers) {
      const before = slot.pages.size;
      // Only remove pages on the original reader that were in this
      // request. Another player may have opened while the reply was in flight.
      for (const page of checked.get(slot) ?? []) if (!open.has(page)) slot.pages.delete(page);
      if (before > 0 && slot.pages.size === 0) {
        // A player may have adopted a page-less preview. Once it leaves,
        // the probes alone must not keep the reader alive.
        if (slot.prime === "preview") slot.prime = "started";
        this.#touch(key, slot);
      }
    }
  }

  #detectType(file: OpenFile): Promise<FileInfo> {
    if (!file.typed) {
      const typed = file.reads
        .read(0, Math.min(SNIFF_BYTES, file.info.size))
        .then((head) => (file.info = withDetectedType(file.info, head)));
      typed.catch(() => {
        if (file.typed === typed) file.typed = undefined;
      });
      file.typed = typed;
    }
    return file.typed;
  }

  #newSlot(key: string, source: AntSource): ReaderSlot {
    const openController = new AbortController();
    const signal = AbortSignal.any([this.#lifetime.signal, openController.signal]);
    const opening = this.#openFile(source, signal);
    const slot: ReaderSlot = {
      openController,
      opening: waitForRead(opening, READ_LIMIT_MS, signal),
      prime: "none",
      lastUsed: Date.now(),
      activeReads: 0,
      pages: new Set(),
    };
    this.#readers.set(key, slot);
    slot.opening.catch((error: unknown) => {
      openController.abort(error);
      // If the SDK finishes opening after cancellation, release its reader.
      void opening.then((file) => file.reads.close(error), () => undefined);
      if (this.#readers.get(key) === slot) this.#readers.delete(key);
    });
    return slot;
  }

  async #openFile(source: AntSource, signal: AbortSignal): Promise<OpenFile> {
    const networkId = this.#networkId;
    const { target, name: givenName, siteEntry } = await this.#target(source, signal);
    signal.throwIfAborted();
    const client = await this.#client();
    signal.throwIfAborted();
    const reader = await client.openFile(target, { signal });
    const name = givenName ?? reader.name;
    const info: FileInfo = { networkId, name, size: reader.size, contentType: resolveContentType(reader.contentType, name, NO_BYTES) };
    return {
      reads: new FileReads(reader),
      ...(siteEntry ? { siteFiles: this.#siteFiles } : {}),
      info,
      // A declared or name-based type needs no bytes.
      typed: info.contentType === UNKNOWN_TYPE ? undefined : Promise.resolve(info),
    };
  }

  async #target(source: AntSource, signal: AbortSignal): Promise<NamedTarget> {
    const dataMap = rawDataMapBytes(source.link);
    if (dataMap) return { target: source.entry ? { dataMap, name: source.entry } : { dataMap } };
    const inSite = source.entry === undefined ? parseSiteBody(source.link.slice(ANT_LINK_PREFIX.length)) : undefined;
    if (inSite && inSite.path !== "") return this.#pathTarget(ANT_LINK_PREFIX + inSite.address, inSite.path, signal);
    const parsed = await this.#parseLink(source.link);
    signal.throwIfAborted();
    if (parsed.kind === "file") {
      if (source.entry === undefined) return { target: parsed.address };
      const held = await this.#stored(source.link);
      if (held?.kind === "manifest") {
        // A file link with an entry names a file of the manifest at the address, website or not.
        const file = held.entries.get(source.entry);
        if (!file) throw new Error(`${held.site ? "The website" : "The manifest"} has no file named ${source.entry}`);
        return { target: file, siteEntry: held.site };
      }
      // Any other file is the file itself, and the entry the name its link gave it.
      const name = fileNameOf(source.entry);
      return name ? { target: parsed.address, name } : { target: parsed.address };
    }
    const entries = parsed.manifest.entries;
    if (entries.length === 0) throw new Error("The manifest lists no files");
    if (source.entry === undefined) return { target: entries[0]! };
    const wanted = source.entry;
    const entry =
      entries.find((candidate) => candidate.path === wanted || candidate.name === wanted) ??
      entries.find((candidate) => manifestFileName(candidate) === wanted);
    if (!entry) throw new Error(`The manifest has no file named ${wanted}`);
    return { target: entry };
  }

  /**
   * The file `ant://<address>/<path>` names: a file of the website or the
   * manifest at the address, found as a web server would find it, or, when
   * the address is a file of any other kind, that file under the name the
   * path gives it.
   */
  async #pathTarget(link: string, path: string, signal: AbortSignal): Promise<NamedTarget> {
    const resolution = await this.site(link, path);
    signal.throwIfAborted();
    switch (resolution.kind) {
      case "entry":
      case "file":
        return this.#target({ link, entry: resolution.entry }, signal);
      case "redirect":
        return this.#pathTarget(link, resolution.path, signal);
      case "missing":
        throw new Error(`${link} has no file ${path}`);
      case "files":
        // Only a root lists files, and a root is the file at the address.
        return this.#target({ link }, signal);
      case "not-site":
        return this.#target({ link, entry: path }, signal);
    }
  }

  /** What the file at a file link holds, read once; `undefined` when it is a plain file. */
  #stored(link: string): Promise<Stored | undefined> {
    let held = this.#held.get(link);
    if (held) {
      // Most recently used last, so the oldest is evicted first.
      this.#held.delete(link);
      this.#held.set(link, held);
      return held;
    }
    held = this.#readStored(link);
    // A failed lookup decides nothing; the next request tries again.
    held.catch(() => {
      if (this.#held.get(link) === held) this.#held.delete(link);
    });
    this.#held.set(link, held);
    if (this.#held.size > MAX_CACHED_SITES) {
      const oldest = this.#held.keys().next().value;
      if (oldest !== undefined) this.#held.delete(oldest);
    }
    return held;
  }

  /**
   * Decide what a file is read as: a manifest, when it is one no larger than
   * the largest the extension reads, which is a website when it has an index
   * page at its root; or an HTML document, which is a website of that one
   * page. Only the first bytes of any other file are read, and those are what
   * showing it reads first anyway.
   */
  async #readStored(link: string): Promise<Stored | undefined> {
    const { signal } = this.#lifetime;
    if ((await this.#parseLink(link)).kind !== "file") return undefined;
    signal.throwIfAborted();
    const source: AntSource = { link };
    return this.#holding(source, async (file): Promise<Stored | undefined> => {
      const { size } = file.info;
      if (size === 0) return undefined;
      const head = await file.reads.read(0, Math.min(SNIFF_BYTES, size));
      if (!MANIFEST_MAGIC.every((byte, index) => head[index] === byte)) {
        return sniffContentType(head) === HTML_TYPE ? { kind: "page" } : undefined;
      }
      if (size > MAX_SITE_MANIFEST_BYTES) return undefined;
      const manifest = await decodeStoredManifest(await readWhole(file), this.#wasmUrl);
      if (!manifest) return undefined;
      const entries = new Map(manifest.entries.map((entry) => [entry.name, entry]));
      const names = new Set(entries.keys());
      return { kind: "manifest", site: siteIndexOf(names) !== undefined, manifest, entries, names };
    });
  }

  #parseLink(link: string): ReturnType<typeof parseManifestLink> {
    let parsed = this.#links.get(link);
    if (!parsed) {
      // A link is the manifest it carries, or an address, which the core checks.
      const manifest = inlineManifestBytes(link);
      parsed = manifest
        ? decodeManifest(manifest, { wasm: this.#wasmUrl }).then((decoded) => ({ kind: "manifest", manifest: decoded }))
        : parseManifestLink(link, { wasm: this.#wasmUrl });
      parsed.catch(() => this.#links.delete(link));
      this.#links.set(link, parsed);
      if (this.#links.size > MAX_CACHED_LINKS) {
        const oldest = this.#links.keys().next().value;
        if (oldest !== undefined) this.#links.delete(oldest);
      }
    }
    return parsed;
  }

  #client(): Promise<AutonomiClient> {
    this.#lastActivity = Date.now();
    if (this.#clientPromise) return this.#clientPromise;
    const connecting = this.#connect(this.#lifetime.signal);
    this.#clientPromise = connecting;
    connecting.catch(() => {
      if (this.#clientPromise === connecting) this.#clientPromise = undefined;
    });
    return connecting;
  }

  async #connect(signal: AbortSignal): Promise<AutonomiClient> {
    const { bootstrapMultiaddr } = this.#config;
    this.#state = "connecting";
    const onProgress = ({ message }: { message: string }) => {
      if (!signal.aborted && this.#state === "connecting") this.#message = message;
    };
    const options = { wasm: this.#wasmUrl, onProgress, signal };
    // Share the entire retry sequence so waiting requests resume together.
    for (let attempt = 0; ; attempt++) {
      this.#lastConnectAttempt = Date.now();
      this.#message = `Connecting to ${this.#network}`;
      try {
        const client = bootstrapMultiaddr
          ? await AutonomiClient.connect(bootstrapMultiaddr, options)
          : await AutonomiClient.connect(options);
        if (signal.aborted) {
          client.close();
          signal.throwIfAborted();
        }
        this.#connected = client;
        this.#state = "connected";
        this.#message = `Connected to ${this.#network}`;
        return client;
      } catch (error) {
        signal.throwIfAborted();
        if (attempt < 2 && isTransientConnectionError(error)) {
          this.#message = "Connection failed, retrying…";
          await backoff(1000 * 2 ** attempt, signal);
          continue;
        }
        this.#state = "failed";
        this.#message = error instanceof Error ? error.message : String(error);
        throw error;
      }
    }
  }

  #closeClient(message: string): void {
    const reason = Object.assign(new Error(message), { code: "CLIENT_CLOSED" });
    this.#lifetime.abort(reason);
    this.#lifetime = new AbortController();
    for (const slot of this.#readers.values()) closeSlot(slot, reason);
    this.#readers.clear();
    this.#held.clear();
    this.#siteFiles = new SiteFiles();
    this.#connected?.close();
    this.#connected = undefined;
    this.#clientPromise = undefined;
    this.#state = "idle";
    this.#message = message;
  }

  #sweep(): void {
    const now = Date.now();
    this.#siteFiles.sweep();
    void this.#releaseClosedPages();
    if (this.#connected?.closed) {
      this.#closeClient("The network client closed");
      this.#connectAhead();
    } else if (this.#config.stayConnected) {
      if (!this.#clientPromise && now - this.#lastConnectAttempt > RECONNECT_INTERVAL_MS) this.#connectAhead();
    } else if (this.#connected && this.#readers.size === 0 && now - this.#lastActivity > CLIENT_IDLE_MS) {
      this.#closeClient("Disconnected while idle; reconnects on next use");
    }
  }

  #evictOverflow(): void {
    while (this.#readers.size > MAX_OPEN_READERS) {
      let oldest: [string, ReaderSlot] | undefined;
      for (const entry of this.#readers) {
        const idle = entry[1].activeReads === 0 && entry[1].pages.size === 0;
        if (idle && (!oldest || entry[1].lastUsed < oldest[1].lastUsed)) oldest = entry;
      }
      if (!oldest) return;
      this.#readers.delete(oldest[0]);
      closeSlot(oldest[1]);
    }
  }
}

function describeManifest(manifest: Manifest): LinkDescription {
  return {
    kind: "manifest",
    ...(manifest.name ? { name: manifest.name } : {}),
    entries: manifest.entries.map((entry) => ({
      name: entry.name,
      ...((entry.knownSize ?? entry.size) !== undefined ? { size: entry.knownSize ?? entry.size } : {}),
    })),
  };
}

/** A file's bytes, read in the largest ranges the reader allows. */
async function readWhole({ reads, info: { size } }: OpenFile): Promise<Uint8Array> {
  const bytes = new Uint8Array(size);
  for (let offset = 0; offset < size; offset += MAX_READ_BYTES) {
    bytes.set(await reads.read(offset, Math.min(MAX_READ_BYTES, size - offset)), offset);
  }
  return bytes;
}

/** The manifest in `bytes`, or `undefined` when they are not a valid one: such a file is shown as a file. */
async function decodeStoredManifest(bytes: Uint8Array, wasm: string): Promise<Manifest | undefined> {
  try {
    return await decodeManifest(bytes, { wasm });
  } catch {
    return undefined;
  }
}

function closeSlot(slot: ReaderSlot, reason?: unknown): void {
  clearTimeout(slot.closeTimer);
  slot.openController.abort(reason);
  slot.opening.then((file) => file.reads.close(reason), () => undefined);
}

/** Keep a type the metadata or name gave; otherwise detect it from the first bytes. */
function withDetectedType(info: FileInfo, head: Uint8Array): FileInfo {
  if (info.contentType !== UNKNOWN_TYPE) return info;
  return { ...info, contentType: resolveContentType(UNKNOWN_TYPE, info.name, head) };
}

function isMedia(contentType: string): boolean {
  const kind = previewKind(contentType);
  return kind === "video" || kind === "audio";
}

function backoff(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    function cancel(): void {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", cancel, { once: true });
  });
}
